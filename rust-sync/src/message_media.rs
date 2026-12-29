use std::time::Duration;

use axum::{
    body::{Body, Bytes},
    extract::{FromRequest, Multipart, Path, Request, State, multipart::MultipartError},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::Response,
};
use ring::digest::{SHA256, digest};
pub(super) use sanad_core::messaging::media::MAX_UPLOAD_BODY;
use sanad_core::{
    messaging::{
        media::{
            self, Attachment, ByteRange, DOWNLOAD_HEADERS, Kind, MAX_FILE, MAX_METADATA,
            UPLOAD_TIMEOUT,
        },
        message_body, message_id,
    },
    wire::js_trim,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Semaphore, SemaphorePermit};
use tokio_postgres::{IsolationLevel, Transaction};

use super::{App, Auth, Problem, Room, append, reply, room_access};
use crate::{ledger, session_identity};

static UPLOAD_SLOTS: Semaphore = Semaphore::const_new(3);
static DOWNLOAD_SLOTS: Semaphore = Semaphore::const_new(4);

pub(super) const ATTACHMENT_SQL: &str =
    "(SELECT jsonb_build_object('kind', a.kind, 'mimeType', a.mime_type,
      'filename', a.filename, 'bytes', a.byte_length)
      FROM public.course_message_media a WHERE a.message_id = course_messages.id) AS attachment";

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
    attachment: Attachment,
    bytes: Vec<u8>,
}

pub(super) fn view(upload: &Upload) -> Value {
    json!(&upload.attachment)
}

fn multipart_error(error: MultipartError) -> Problem {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        Problem::TooLarge
    } else {
        Problem::Invalid
    }
}

fn filename(value: &str) -> Option<String> {
    media::filename(js_trim(value))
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
    let attachment = Attachment::inspect(metadata.kind, &filename, &bytes)?;
    Ok((metadata, Upload { attachment, bytes }))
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
    let (metadata, media) = tokio::time::timeout(UPLOAD_TIMEOUT, read_upload(multipart))
        .await
        .map_err(|_| Problem::Unavailable)??;
    let room = Room {
        course_id: metadata.course_id,
        group_id: metadata.group_id,
    }
    .normalized()?;
    if !ledger::valid_uuid(&metadata.id) {
        return Err(Problem::Invalid);
    }
    let id = message_id(&metadata.id)?;
    let body = message_body(&metadata.body, true)?;
    let message = append(&app, &auth, &room, &id, body, None, Some(&media)).await?;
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
    if !upload.attachment.within_quota(used as u64) {
        return Err(Problem::TooLarge);
    }
    tx.execute(
        "INSERT INTO public.course_message_media(message_id, kind, mime_type, filename, bytes)
         VALUES ($1::text::uuid, $2, $3, $4, $5)",
        &[
            &id,
            &upload.attachment.kind.name(),
            &upload.attachment.mime_type,
            &upload.attachment.filename,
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
                &upload.attachment.kind.name(),
                &upload.attachment.mime_type,
                &upload.attachment.filename,
                &size,
                &checksum.as_ref(),
            ],
        )
        .await?;
    Ok(found.is_some())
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
        .is_some_and(|origin| origin != app.origin)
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
    let mut response = Response::builder().header(header::CONTENT_TYPE, mime_type);
    for (name, value) in DOWNLOAD_HEADERS {
        response = response.header(name, value);
    }
    let ranges: Vec<_> = headers
        .get_all(header::RANGE)
        .iter()
        .take(2)
        .map(|value| value.to_str().unwrap_or_default())
        .collect();
    let slice = match media::download(
        size,
        method != Method::GET,
        headers.contains_key(header::IF_RANGE),
        &ranges,
    ) {
        media::Download::Full => ByteRange {
            start: 0,
            end: size - 1,
        },
        media::Download::Partial(range) => {
            response = response.status(StatusCode::PARTIAL_CONTENT).header(
                header::CONTENT_RANGE,
                format!("bytes {}-{}/{size}", range.start, range.end),
            );
            range
        }
        media::Download::Unsatisfiable => {
            return response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .header(header::CONTENT_LENGTH, "0")
                .body(Body::empty())
                .map_err(|_| Problem::Unavailable);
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
        fn sniff(kind: Kind, bytes: &[u8]) -> Option<String> {
            Attachment::inspect(kind, "fixture", bytes)
                .ok()
                .map(|attachment| attachment.mime_type)
        }
        let video = movie(b"mp42", b"vide");
        let voice = movie(b"M4A ", b"soun");
        let quicktime = movie(b"qt  ", b"vide");
        assert_eq!(sniff(Kind::Video, &video), Some("video/mp4".to_owned()));
        assert_eq!(sniff(Kind::Voice, &video), None);
        assert_eq!(
            sniff(Kind::Video, &quicktime),
            Some("video/quicktime".to_owned())
        );
        assert_eq!(sniff(Kind::Voice, &voice), Some("audio/mp4".to_owned()));
        assert_eq!(sniff(Kind::Video, &voice), None);
        assert_eq!(sniff(Kind::Video, &video[..16]), None);

        let mut webm = b"\x1a\x45\xdf\xa3\x87\x42\x82\x84webm\x18\x53\x80\x67\x01\xff\xff\xff\xff\xff\xff\xff\x16\x54\xae\x6b\x85\xae\x83\x83\x81\x02".to_vec();
        assert_eq!(sniff(Kind::Voice, &webm), Some("audio/webm".to_owned()));
        assert_eq!(sniff(Kind::Video, &webm), None);
        *webm.last_mut().unwrap() = 1;
        assert_eq!(sniff(Kind::Video, &webm), Some("video/webm".to_owned()));
        assert_eq!(sniff(Kind::Voice, &webm), None);
        assert_eq!(
            sniff(Kind::Image, b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            None
        );
    }

    #[test]
    fn accepts_international_filenames_and_rejects_paths_and_controls() {
        assert_eq!(filename(" شرح الطالب.mp4 "), Some("شرح الطالب.mp4".into()));
        assert_eq!(filename("\t photo.png\r\n"), Some("photo.png".into()));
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
