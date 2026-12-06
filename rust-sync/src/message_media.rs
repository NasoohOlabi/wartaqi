use std::{mem, time::Duration};

use axum::{
    body::{Body, Bytes},
    extract::{FromRequest, Multipart, Path, Request, State, multipart::MultipartError},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::Response,
};
use ring::digest::{SHA256, digest};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Semaphore, SemaphorePermit};
use tokio_postgres::{IsolationLevel, Transaction};

use super::{App, Auth, Problem, Room, append, reply, room_access};
use crate::{ledger, session_identity};

const MIB: usize = 1024 * 1024;
const MAX_FILE: usize = 24 * MIB;
const MAX_METADATA: usize = 16 * 1024;
pub(super) const MAX_UPLOAD_BODY: usize = MAX_FILE + MAX_METADATA + 4096;
const DAILY_QUOTA: i64 = 96 * MIB as i64;
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(180);
static UPLOAD_SLOTS: Semaphore = Semaphore::const_new(3);
static DOWNLOAD_SLOTS: Semaphore = Semaphore::const_new(4);

pub(super) const ATTACHMENT_SQL: &str =
    "(SELECT jsonb_build_object('kind', a.kind, 'mimeType', a.mime_type,
      'filename', a.filename, 'bytes', a.byte_length)
      FROM public.course_message_media a WHERE a.message_id = course_messages.id) AS attachment";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Image,
    Video,
    Voice,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Video => "video",
            Self::Voice => "voice",
        }
    }

    fn max_bytes(self) -> usize {
        match self {
            Self::Image => 8 * MIB,
            Self::Video => MAX_FILE,
            Self::Voice => 4 * MIB,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Metadata {
    course_id: String,
    group_id: String,
    id: String,
    kind: Kind,
    #[serde(default)]
    body: String,
}

pub(super) struct Upload {
    kind: Kind,
    mime_type: &'static str,
    filename: String,
    bytes: Vec<u8>,
}

pub(super) fn view(upload: &Upload) -> Value {
    json!({
        "kind": upload.kind.name(), "mimeType": upload.mime_type,
        "filename": upload.filename, "bytes": upload.bytes.len(),
    })
}

fn multipart_error(error: MultipartError) -> Problem {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        Problem::TooLarge
    } else {
        Problem::Invalid
    }
}

fn filename(value: &str) -> Option<String> {
    let value = ledger::js_trim(value);
    if value.is_empty()
        || value.len() > 255
        || matches!(value, "." | "..")
        || value.chars().any(|character| {
            character.is_control()
                || matches!(character, '/' | '\\' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    Some(value.to_owned())
}

async fn read_upload(mut multipart: Multipart) -> Result<(Metadata, Upload), Problem> {
    let mut metadata: Option<Metadata> = None;
    let mut file = None;
    while let Some(mut field) = multipart.next_field().await.map_err(multipart_error)? {
        let is_file = match field.name() {
            Some("metadata") if metadata.is_none() && field.file_name().is_none() => false,
            Some("file") if file.is_none() => true,
            _ => return Err(Problem::Invalid),
        };
        let max_bytes = if is_file {
            metadata
                .as_ref()
                .map_or(MAX_FILE, |item| item.kind.max_bytes())
        } else {
            MAX_METADATA
        };
        let name = if is_file {
            Some(
                field
                    .file_name()
                    .and_then(filename)
                    .ok_or(Problem::Invalid)?,
            )
        } else {
            None
        };
        let mut bytes = Vec::new();
        while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
            if chunk.len() > max_bytes - bytes.len() {
                return Err(Problem::TooLarge);
            }
            bytes.extend_from_slice(&chunk);
        }
        if let Some(name) = name {
            file = Some((name, bytes));
        } else {
            metadata = Some(serde_json::from_slice(&bytes).map_err(|_| Problem::Invalid)?);
        }
    }
    let metadata = metadata.ok_or(Problem::Invalid)?;
    let (filename, bytes) = file.ok_or(Problem::Invalid)?;
    if bytes.len() > metadata.kind.max_bytes() {
        return Err(Problem::TooLarge);
    }
    let mime_type = sniff(metadata.kind, &bytes).ok_or(Problem::Invalid)?;
    let upload = Upload {
        kind: metadata.kind,
        mime_type,
        filename,
        bytes,
    };
    Ok((metadata, upload))
}

pub(super) async fn upload(State(app): State<App>, request: Request) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    {
        let mut client = app.pool.get().await?;
        let tx = client.build_transaction().read_only(true).start().await?;
        auth.check_session(&tx).await?;
        auth.grant(&tx).await?;
        tx.commit().await?;
    }
    let _slot = UPLOAD_SLOTS
        .try_acquire()
        .map_err(|_| Problem::Unavailable)?;
    let multipart = Multipart::from_request(request, &app)
        .await
        .map_err(|_| Problem::Invalid)?;
    let (mut metadata, media) = tokio::time::timeout(UPLOAD_TIMEOUT, read_upload(multipart))
        .await
        .map_err(|_| Problem::Unavailable)??;
    let room = Room {
        course_id: metadata.course_id,
        group_id: metadata.group_id,
    }
    .normalized()?;
    let body = ledger::js_trim(&metadata.body);
    if !ledger::valid_uuid(&metadata.id) || body.chars().count() > 2000 || body.contains('\0') {
        return Err(Problem::Invalid);
    }
    metadata.id.make_ascii_lowercase();
    let message = append(&app, &auth, &room, &metadata.id, body, None, Some(&media)).await?;
    Ok(reply(json!({ "message": message })))
}

pub(super) async fn insert(
    tx: &Transaction<'_>,
    id: &str,
    subject: &str,
    upload: &Upload,
) -> Result<(), Problem> {
    // Serialize the quota across rooms without blocking another account's uploads.
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 31))",
        &[&subject],
    )
    .await?;
    let used: i64 = tx
        .query_one(
            "SELECT COALESCE(sum(a.byte_length), 0)
             FROM public.course_messages m
             JOIN public.course_message_media a ON a.message_id = m.id
             WHERE m.author_subject = $1 AND m.created_at > statement_timestamp() - interval '24 hours'",
            &[&subject],
        )
        .await?
        .get(0);
    if used + upload.bytes.len() as i64 > DAILY_QUOTA {
        return Err(Problem::TooLarge);
    }
    tx.execute(
        "INSERT INTO public.course_message_media(message_id, kind, mime_type, filename, bytes)
         VALUES ($1::text::uuid, $2, $3, $4, $5)",
        &[
            &id,
            &upload.kind.name(),
            &upload.mime_type,
            &upload.filename,
            &upload.bytes,
        ],
    )
    .await?;
    Ok(())
}

pub(super) async fn matches(
    tx: &Transaction<'_>,
    id: &str,
    upload: &Upload,
) -> Result<bool, tokio_postgres::Error> {
    let checksum = digest(&SHA256, &upload.bytes);
    let size = upload.bytes.len() as i32;
    let found = tx
        .query_opt(
            "SELECT 1 FROM public.course_message_media
             WHERE message_id = $1::text::uuid AND kind = $2 AND mime_type = $3
               AND filename = $4 AND byte_length = $5 AND digest = $6",
            &[
                &id,
                &upload.kind.name(),
                &upload.mime_type,
                &upload.filename,
                &size,
                &checksum.as_ref(),
            ],
        )
        .await?;
    Ok(found.is_some())
}

#[derive(Debug, PartialEq, Eq)]
struct ByteRange {
    start: i32,
    end: i32,
}

impl ByteRange {
    fn parse(value: &str, size: i32) -> Option<Self> {
        fn number(value: &str) -> Option<u64> {
            if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            // An arbitrarily large endpoint or suffix extends to the end of the representation.
            Some(value.parse().unwrap_or(u64::MAX))
        }

        let (unit, boundaries) = value.split_once('=')?;
        if !unit.eq_ignore_ascii_case("bytes") || size <= 0 {
            return None;
        }
        let (start, end) = boundaries.split_once('-')?;
        let upper = size as u64 - 1;
        let (start, end) = if start.is_empty() {
            let suffix = number(end)?;
            if suffix == 0 {
                return None;
            }
            ((size as u64).saturating_sub(suffix), upper)
        } else {
            let start = number(start)?;
            let end = if end.is_empty() {
                upper
            } else {
                number(end)?.min(upper)
            };
            if start > end {
                return None;
            }
            (start, end)
        };
        Some(Self {
            start: start as i32,
            end: end as i32,
        })
    }

    fn length(&self) -> i32 {
        self.end - self.start + 1
    }
}

struct Download {
    data: Vec<u8>,
    _slot: SemaphorePermit<'static>,
}

impl AsRef<[u8]> for Download {
    fn as_ref(&self) -> &[u8] {
        &self.data
    }
}

pub(super) async fn download(
    State(app): State<App>,
    Path(id): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    if headers
        .get(header::ORIGIN)
        .is_some_and(|origin| origin != &app.origin)
        || headers
            .get("sec-fetch-site")
            .is_some_and(|site| site != "same-origin" && site != "none")
    {
        return Err(Problem::Forbidden);
    }
    if !ledger::valid_uuid(&id) {
        return Err(Problem::Invalid);
    }
    let token =
        session_identity::token(&headers, &app.secret, app.secure).ok_or(Problem::Unauthorized)?;
    let download_slot = if method == Method::HEAD {
        None
    } else {
        Some(
            tokio::time::timeout(Duration::from_secs(5), DOWNLOAD_SLOTS.acquire())
                .await
                .map_err(|_| Problem::Unavailable)?
                .map_err(|_| Problem::Unavailable)?,
        )
    };
    let mut client = app.pool.get().await?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    let subject = session_identity::user_id(&*tx, &token)
        .await?
        .ok_or(Problem::Unauthorized)?;
    let auth = Auth { subject, token };
    auth.grant(&tx).await?;
    let metadata = tx
        .query_opt(
            "SELECT m.course_id::text, m.group_id, a.mime_type, a.byte_length
             FROM public.course_message_media a JOIN public.course_messages m ON m.id = a.message_id
             WHERE a.message_id = $1::text::uuid",
            &[&id],
        )
        .await?
        .ok_or(Problem::Forbidden)?;
    let room = Room {
        course_id: metadata.get(0),
        group_id: metadata.get(1),
    };
    room_access(&tx, &auth.subject, &room).await?;
    let mime_type: String = metadata.get(2);
    let size: i32 = metadata.get(3);
    let mut response = Response::builder()
        .header(header::CACHE_CONTROL, "private, no-store, no-transform")
        .header(header::CONTENT_TYPE, mime_type)
        .header(header::CONTENT_DISPOSITION, "inline")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header("cross-origin-resource-policy", "same-origin")
        .header(header::ACCEPT_RANGES, "bytes");

    let requested = headers.get_all(header::RANGE);
    let range = if method == Method::GET && !headers.contains_key(header::IF_RANGE) {
        if let Some(value) = requested.iter().next() {
            match value
                .to_str()
                .ok()
                .and_then(|value| ByteRange::parse(value, size))
            {
                Some(range) if requested.iter().count() == 1 => Some(range),
                _ => {
                    return Ok(response
                        .status(StatusCode::RANGE_NOT_SATISFIABLE)
                        .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                        .header(header::CONTENT_LENGTH, "0")
                        .body(Body::empty())
                        .map_err(|_| Problem::Unavailable)?);
                }
            }
        } else {
            None
        }
    } else {
        None
    };
    let slice = if let Some(range) = range {
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{size}", range.start, range.end),
        );
        range
    } else {
        ByteRange {
            start: 0,
            end: size - 1,
        }
    };
    let length = slice.length();
    let body = if let Some(slot) = download_slot {
        let start = slice.start + 1;
        let row = tx
            .query_one(
                "SELECT substring(bytes FROM $2 FOR $3) FROM public.course_message_media
                 WHERE message_id = $1::text::uuid",
                &[&id, &start, &length],
            )
            .await?;
        Body::from(Bytes::from_owner(Download {
            data: row.get(0),
            _slot: slot,
        }))
    } else {
        Body::empty()
    };
    tx.commit().await?;
    response
        .header(header::CONTENT_LENGTH, HeaderValue::from(length))
        .body(body)
        .map_err(|_| Problem::Unavailable)
}

fn sniff(kind: Kind, bytes: &[u8]) -> Option<&'static str> {
    match kind {
        Kind::Image
            if bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR") && bytes.len() >= 33 =>
        {
            Some("image/png")
        }
        Kind::Image if bytes.starts_with(b"\xff\xd8\xff") => Some("image/jpeg"),
        Kind::Image if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => {
            Some("image/gif")
        }
        Kind::Image
            if bytes.starts_with(b"RIFF")
                && matches!(
                    bytes.get(8..16),
                    Some(b"WEBPVP8 " | b"WEBPVP8L" | b"WEBPVP8X")
                ) =>
        {
            Some("image/webp")
        }
        Kind::Voice if ogg_audio(bytes) => Some("audio/ogg"),
        Kind::Video | Kind::Voice if bytes.starts_with(b"\x1a\x45\xdf\xa3") => {
            let (video, audio) = webm_tracks(bytes)?;
            match kind {
                Kind::Video if video => Some("video/webm"),
                Kind::Voice if audio && !video => Some("audio/webm"),
                _ => None,
            }
        }
        Kind::Video | Kind::Voice => {
            let (quicktime, video, audio) = iso_tracks(bytes)?;
            match kind {
                Kind::Video if video && quicktime => Some("video/quicktime"),
                Kind::Video if video => Some("video/mp4"),
                Kind::Voice if audio && !video && !quicktime => Some("audio/mp4"),
                _ => None,
            }
        }
        Kind::Image => None,
    }
}

fn ogg_audio(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"OggS\0\x02") {
        return false;
    }
    let Some(segments) = bytes.get(26) else {
        return false;
    };
    let Some(packet) = bytes.get(27 + usize::from(*segments)..) else {
        return false;
    };
    packet.starts_with(b"OpusHead") || packet.starts_with(b"\x01vorbis")
}

fn ebml_number(bytes: &mut &[u8], id: bool) -> Option<(u64, bool)> {
    let first = *bytes.first()?;
    let width = first.leading_zeros() as usize + 1;
    if width > if id { 4 } else { 8 } {
        return None;
    }
    let (number, remaining) = bytes.split_at_checked(width)?;
    *bytes = remaining;
    let mask = (0xffu16 >> width) as u8;
    let value = number[1..].iter().fold(
        u64::from(if id { first } else { first & mask }),
        |number, byte| (number << 8) | u64::from(*byte),
    );
    Some((value, !id && value == (1 << (width * 7)) - 1))
}

fn ebml_elements(mut bytes: &[u8]) -> impl Iterator<Item = (u64, &[u8])> {
    std::iter::from_fn(move || {
        let mut input = mem::take(&mut bytes);
        let (id, _) = ebml_number(&mut input, true)?;
        let (length, unknown) = ebml_number(&mut input, false)?;
        let length = if unknown && id == 0x1853_8067 {
            input.len()
        } else {
            usize::try_from(length).ok()?
        };
        let (value, remaining) = input.split_at_checked(length)?;
        bytes = remaining;
        Some((id, value))
    })
}

fn webm_tracks(bytes: &[u8]) -> Option<(bool, bool)> {
    let mut elements = ebml_elements(bytes);
    let (0x1a45_dfa3, header) = elements.next()? else {
        return None;
    };
    if !ebml_elements(header).any(|(id, value)| id == 0x4282 && value == b"webm") {
        return None;
    }
    let (_, segment) = elements.find(|(id, _)| *id == 0x1853_8067)?;
    let (_, tracks) = ebml_elements(segment).find(|(id, _)| *id == 0x1654_ae6b)?;
    let mut video = false;
    let mut audio = false;
    for (id, entry) in ebml_elements(tracks) {
        if id == 0xae {
            for (id, value) in ebml_elements(entry) {
                if id == 0x83 {
                    match value {
                        [1] => video = true,
                        [2] => audio = true,
                        _ => (),
                    }
                }
            }
        }
    }
    Some((video, audio))
}

fn iso_boxes(mut bytes: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    std::iter::from_fn(move || {
        let input = mem::take(&mut bytes);
        let size = u32::from_be_bytes(input.get(..4)?.try_into().ok()?);
        let kind = input.get(4..8)?;
        let (length, header_size) = match size {
            0 => (input.len(), 8),
            1 => (
                usize::try_from(u64::from_be_bytes(input.get(8..16)?.try_into().ok()?)).ok()?,
                16,
            ),
            _ => (size as usize, 8),
        };
        let (value, remaining) = input.split_at_checked(length)?;
        let value = value.get(header_size..)?;
        bytes = remaining;
        Some((kind, value))
    })
}

fn iso_tracks(bytes: &[u8]) -> Option<(bool, bool, bool)> {
    let mut movie = None;
    let mut quicktime = None;
    for (kind, value) in iso_boxes(bytes) {
        match kind {
            b"ftyp" => {
                let brand = value.get(..4)?;
                let compatible = value.get(8..)?.chunks_exact(4);
                let mut brands = std::iter::once(brand).chain(compatible);
                quicktime = if brand == b"qt  " {
                    Some(true)
                } else if brands.any(|brand| {
                    matches!(
                        brand,
                        b"isom"
                            | b"iso2"
                            | b"iso3"
                            | b"iso4"
                            | b"iso5"
                            | b"iso6"
                            | b"iso7"
                            | b"iso8"
                            | b"iso9"
                            | b"mp41"
                            | b"mp42"
                            | b"avc1"
                            | b"dash"
                            | b"M4A "
                            | b"M4V "
                            | b"MSNV"
                    )
                }) {
                    Some(false)
                } else {
                    None
                };
            }
            b"moov" => movie = Some(value),
            _ => (),
        }
    }
    let (mut video, mut audio) = (false, false);
    for (_, track) in iso_boxes(movie?).filter(|(kind, _)| *kind == b"trak") {
        for (_, media) in iso_boxes(track).filter(|(kind, _)| *kind == b"mdia") {
            for (_, handler) in iso_boxes(media).filter(|(kind, _)| *kind == b"hdlr") {
                match handler.get(8..12) {
                    Some(b"vide") => video = true,
                    Some(b"soun") => audio = true,
                    _ => (),
                }
            }
        }
    }
    Some((quicktime?, video, audio))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_byte_ranges() {
        let cases = [
            ("bytes=0-0", Some((0, 0))),
            ("Bytes=3-", Some((3, 7))),
            ("bytes=3-100", Some((3, 7))),
            ("bytes=-3", Some((5, 7))),
            ("bytes=-90000000000000000000000", Some((0, 7))),
            ("bytes=9-10", None),
            ("bytes=-0", None),
            ("bytes=5-3", None),
            ("bytes=0-1,4-5", None),
            ("bits=0-1", None),
        ];
        for (requested, expected) in cases {
            assert_eq!(
                ByteRange::parse(requested, 8).map(|range| (range.start, range.end)),
                expected,
                "{requested}"
            );
        }
    }

    fn movie(brand: &[u8; 4], handler: &[u8; 4]) -> Vec<u8> {
        fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
            let size = (body.len() as u32 + 8).to_be_bytes();
            [size.as_slice(), kind, body].concat()
        }
        let media = atom(b"hdlr", &[&[0; 8], handler.as_slice()].concat());
        let track = atom(b"trak", &atom(b"mdia", &media));
        [
            atom(b"ftyp", &[brand.as_slice(), &[0; 4]].concat()),
            atom(b"moov", &track),
        ]
        .concat()
    }

    #[test]
    fn recognizes_container_and_requires_the_correct_media_track() {
        let video = movie(b"mp42", b"vide");
        let voice = movie(b"M4A ", b"soun");
        let quicktime = movie(b"qt  ", b"vide");
        assert_eq!(sniff(Kind::Video, &video), Some("video/mp4"));
        assert_eq!(sniff(Kind::Voice, &video), None);
        assert_eq!(sniff(Kind::Video, &quicktime), Some("video/quicktime"));
        assert_eq!(sniff(Kind::Voice, &voice), Some("audio/mp4"));
        assert_eq!(sniff(Kind::Video, &voice), None);
        assert_eq!(sniff(Kind::Video, &video[..16]), None);

        let mut webm = b"\x1a\x45\xdf\xa3\x87\x42\x82\x84webm\x18\x53\x80\x67\x01\xff\xff\xff\xff\xff\xff\xff\x16\x54\xae\x6b\x85\xae\x83\x83\x81\x02".to_vec();
        assert_eq!(sniff(Kind::Voice, &webm), Some("audio/webm"));
        assert_eq!(sniff(Kind::Video, &webm), None);
        *webm.last_mut().unwrap() = 1;
        assert_eq!(sniff(Kind::Video, &webm), Some("video/webm"));
        assert_eq!(sniff(Kind::Voice, &webm), None);
        assert_eq!(
            sniff(Kind::Image, b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            None
        );
    }

    #[test]
    fn accepts_international_filenames_and_rejects_paths_and_controls() {
        assert_eq!(filename(" شرح الطالب.mp4 "), Some("شرح الطالب.mp4".into()));
        for value in [
            "",
            ".",
            "..",
            "..\\file",
            "../file",
            "image\n.png",
            "photo\u{202e}.png",
        ] {
            assert_eq!(filename(value), None);
        }
    }
}
