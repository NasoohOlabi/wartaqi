use std::{collections::BTreeSet, env, time::Duration};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{NaiveDate, Utc};
use reqwest::{Client, Response, Url};
use ring::{
    rand::SystemRandom,
    signature::{RSA_PKCS1_SHA256, RsaKeyPair},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

use crate::{Result, schema};

const MAX_PROVIDER_BODY: usize = 8 * 1024 * 1024;
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const JWT_GRANT: &str = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const SHEETS_SCOPE: &str = "https://www.googleapis.com/auth/spreadsheets";
const GRID_FIELDS: &str = "spreadsheetId,properties(title),namedRanges(namedRangeId,range),sheets(properties(sheetId,title,sheetType,gridProperties(rowCount,columnCount)),merges,protectedRanges(range,namedRangeId),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,effectiveFormat(numberFormat(type)),dataValidation(condition,strict)))))";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    spreadsheet_id: String,
    sheet_id: u32,
    course_id: String,
    header_row: usize,
    name_columns: Vec<usize>,
    exceptions: Vec<Exception>,
    review_sheet_id: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Exception {
    name: String,
    date: String,
}

struct Credentials {
    email: String,
    key_id: String,
    key: RsaKeyPair,
}

#[derive(Deserialize)]
struct ServiceAccountKey {
    #[serde(rename = "type")]
    kind: String,
    client_email: String,
    private_key_id: String,
    private_key: String,
}

impl Credentials {
    fn from_json(raw: &str) -> Result<Self> {
        let account: ServiceAccountKey =
            serde_json::from_str(raw).map_err(|_| "Invalid Sheets service account key")?;
        if account.kind != "service_account"
            || account.client_email.len() > 320
            || !account.client_email.ends_with(".gserviceaccount.com")
            || account
                .client_email
                .chars()
                .any(|ch| ch.is_control() || ch.is_whitespace())
            || !(1..=128).contains(&account.private_key_id.len())
            || !account
                .private_key_id
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("Invalid Sheets service account identity".into());
        }
        use rustls_pki_types::{PrivatePkcs8KeyDer, pem::PemObject};
        if account.private_key.len() > 8192 {
            return Err("Invalid Sheets service account key length".into());
        }
        let der = PrivatePkcs8KeyDer::from_pem_slice(account.private_key.as_bytes())
            .map_err(|_| "Invalid Sheets service account key format")?;
        let key = RsaKeyPair::from_pkcs8(der.secret_pkcs8_der())
            .map_err(|_| "Invalid Sheets service account RSA key")?;
        Ok(Self {
            email: account.client_email,
            key_id: account.private_key_id,
            key,
        })
    }

    fn assertion(&self) -> Result<String> {
        let now = Utc::now().timestamp();
        let header = json!({"alg":"RS256","typ":"JWT","kid":self.key_id});
        let claims = json!({"aud":TOKEN_URL,"iss":self.email,"scope":SHEETS_SCOPE,"iat":now,"exp":now + 300});
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let mut signature = vec![0; self.key.public().modulus_len()];
        self.key
            .sign(
                &RSA_PKCS1_SHA256,
                &SystemRandom::new(),
                input.as_bytes(),
                &mut signature,
            )
            .map_err(|_| "Could not sign Sheets service account assertion")?;
        Ok(format!("{input}.{}", URL_SAFE_NO_PAD.encode(signature)))
    }
}

pub(crate) struct Sheets {
    client: Client,
    config: Config,
    credentials: Credentials,
    token_url: Url,
    base_url: Url,
}

/// One-way export of saved course attendance to the configured worksheet.
pub struct AttendanceSheetSync {
    sheets: Sheets,
}

impl AttendanceSheetSync {
    /// Load the existing Sheets target and service account configuration.
    /// Return `None` if no target is configured.
    pub fn from_env() -> std::result::Result<Option<Self>, String> {
        Sheets::from_env()
            .map(|sheets| sheets.map(|sheets| Self { sheets }))
            .map_err(|_| "Invalid attendance Sheets configuration".into())
    }

    pub fn course_id(&self) -> &str {
        self.sheets.course_id()
    }

    /// Check eligible boxes from an unwrapped `get_course_attendance_matrix` result.
    /// Return the number of changes confirmed by worksheet readback.
    /// Each call writes at most 1,000 boxes. Later calls pick up any remaining changes.
    pub async fn sync(&self, matrix: Value) -> std::result::Result<usize, String> {
        crate::boolean_matrix::sync(&self.sheets, matrix).await
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
pub(crate) enum Cell {
    Invalid,
    Unchecked,
    Checked,
    Protected,
}

#[derive(Serialize)]
pub(crate) struct Row {
    pub key: String,
    pub cells: Vec<Cell>,
}

#[derive(Serialize)]
pub(crate) struct Grid {
    pub url: String,
    pub title: String,
    pub tab: String,
    pub columns: Vec<Option<String>>,
    pub rows: Vec<Row>,
    pub exceptions: BTreeSet<(String, String)>,
}

#[derive(Clone, Copy)]
pub(crate) struct Position {
    pub row: usize,
    pub column: usize,
}

impl Config {
    fn valid(&self) -> bool {
        (1..=128).contains(&self.spreadsheet_id.len())
            && self
                .spreadsheet_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            && self.sheet_id <= i32::MAX as u32
            && self
                .review_sheet_id
                .is_none_or(|id| id != self.sheet_id && id <= i32::MAX as u32)
            && schema::uuid(&self.course_id)
            && (1..=1000).contains(&self.header_row)
            && (1..=3).contains(&self.name_columns.len())
            && self.name_columns.iter().all(|col| (1..=128).contains(col))
            && self.name_columns.iter().collect::<BTreeSet<_>>().len() == self.name_columns.len()
            && self.exceptions.len() <= 1000
            && self
                .exceptions
                .iter()
                .all(|entry| !name_key(&entry.name).is_empty() && schema::date(&entry.date))
    }
}

impl Sheets {
    pub(crate) fn from_env() -> Result<Option<Self>> {
        let config = match env::var("WARTAQ_SHEETS_TARGET") {
            Ok(raw) => serde_json::from_str::<Config>(&raw).map_err(|_| "Invalid Sheets target")?,
            Err(env::VarError::NotPresent) => return Ok(None),
            Err(_) => return Err("Invalid Sheets target".into()),
        };
        let key = env::var("WARTAQ_SHEETS_SERVICE_ACCOUNT_JSON")
            .map_err(|_| "Missing Sheets service account key")?;
        Self::new(
            config,
            Credentials::from_json(&key)?,
            TOKEN_URL.parse()?,
            "https://sheets.googleapis.com/v4/spreadsheets/".parse()?,
        )
        .map(Some)
    }

    fn new(
        config: Config,
        credentials: Credentials,
        token_url: Url,
        base_url: Url,
    ) -> Result<Self> {
        if !config.valid() {
            return Err("Invalid Sheets target".into());
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(8))
            .build()?;
        Ok(Self {
            client,
            config,
            credentials,
            token_url,
            base_url,
        })
    }

    pub(crate) fn course_id(&self) -> &str {
        &self.config.course_id
    }

    pub(crate) async fn token(&self) -> Result<String> {
        let assertion = self.credentials.assertion()?;
        let response = self
            .client
            .post(self.token_url.clone())
            .form(&[("grant_type", JWT_GRANT), ("assertion", assertion.as_str())])
            .send()
            .await
            .map_err(|_| "Sheets OAuth unavailable")?;
        let body = body(response).await?;
        if !body["token_type"]
            .as_str()
            .is_some_and(|kind| kind.eq_ignore_ascii_case("Bearer"))
        {
            return Err("Invalid Sheets OAuth response".into());
        }
        body["access_token"]
            .as_str()
            .filter(|token| !token.is_empty() && token.len() <= 4096)
            .map(str::to_owned)
            .ok_or_else(|| "Invalid Sheets OAuth response".into())
    }

    pub(crate) async fn read(&self, token: &str) -> Result<Grid> {
        let mut filters = vec![json!({"gridRange":{"sheetId":self.config.sheet_id}})];
        if let Some(id) = self.config.review_sheet_id {
            filters.push(json!({"gridRange":{"sheetId":id}}));
        }
        let response = self
            .client
            .post(
                self.base_url
                    .join(&format!("./{}:getByDataFilter", self.config.spreadsheet_id))?,
            )
            .query(&[("fields", GRID_FIELDS), ("prettyPrint", "false")])
            .bearer_auth(token)
            .json(&json!({"dataFilters":filters}))
            .send()
            .await
            .map_err(|_| "Sheets read unavailable")?;
        self.parse(&body(response).await?)
    }

    pub(crate) async fn set_checked(&self, token: &str, positions: &[Position]) -> Result<()> {
        let sheet = self.config.sheet_id;
        let requests: Vec<_> = positions
            .iter()
            .map(|pos| {
                json!({"updateCells":{
                    "start":{"sheetId":sheet,"rowIndex":pos.row,"columnIndex":pos.column},
                    "rows":[{"values":[{"userEnteredValue":{"boolValue":true}}]}],
                    "fields":"userEnteredValue"
                }})
            })
            .collect();
        let response = self
            .client
            .post(
                self.base_url
                    .join(&format!("./{}:batchUpdate", self.config.spreadsheet_id))?,
            )
            .bearer_auth(token)
            .json(&json!({"requests":requests}))
            .send()
            .await
            .map_err(|_| "Sheets write response unavailable")?;
        if !response.status().is_success() {
            return Err("Sheets write response unsuccessful".into());
        }
        Ok(())
    }

    fn parse(&self, input: &Value) -> Result<Grid> {
        let config = &self.config;
        if input["spreadsheetId"] != config.spreadsheet_id {
            return Err("Sheets workbook changed".into());
        }
        let sheets = input["sheets"].as_array().ok_or("Sheets tab unavailable")?;
        let find = |id| {
            let mut matching = sheets
                .iter()
                .filter(|sheet| sheet["properties"]["sheetId"] == id);
            let one = matching.next().ok_or("Configured Sheets tab unavailable")?;
            if matching.next().is_some() || one["properties"]["sheetType"] != "GRID" {
                return Err("Configured Sheets tab invalid");
            }
            Ok(one)
        };
        let sheet = find(config.sheet_id)?;
        let rows = grid_rows(sheet)?;
        let header = rows
            .get(config.header_row - 1)
            .ok_or("Sheets header row unavailable")?;
        let columns = header
            .iter()
            .enumerate()
            .map(|(index, cell)| {
                if config.name_columns.contains(&(index + 1)) {
                    None
                } else {
                    cell_date(cell)
                }
            })
            .collect::<Vec<_>>();
        let mut exceptions: BTreeSet<_> = config
            .exceptions
            .iter()
            .map(|entry| (name_key(&entry.name), entry.date.clone()))
            .collect();
        if let Some(id) = config.review_sheet_id {
            let review = grid_rows(find(id)?)?;
            let headings = review.first().ok_or("Sheets review tab has no headers")?;
            let headings_match = headings.first().and_then(plain_text) == Some("name")
                && headings.get(1).and_then(plain_text) == Some("date");
            if !headings_match {
                return Err("Invalid Sheets review headers".into());
            }
            for row in review.iter().skip(1) {
                let name = row
                    .first()
                    .and_then(plain_text)
                    .map(name_key)
                    .unwrap_or_default();
                let date = row.get(1).and_then(cell_date);
                if let Some(date) = date.filter(|_| !name.is_empty()) {
                    exceptions.insert((name, date));
                } else if row.first().is_some_and(has_value) || row.get(1).is_some_and(has_value) {
                    return Err("Invalid Sheets review exception".into());
                }
            }
        }
        let mut protected = ranges(input, sheet)?;
        protected.extend(optional_array(sheet, "merges")?);
        let mut grid = Vec::new();
        for (row_index, row) in rows.iter().enumerate() {
            let mut name = Vec::new();
            let mut editable_name = row_index >= config.header_row;
            for &column in &config.name_columns {
                let Some(cell) = row.get(column - 1) else {
                    editable_name = false;
                    continue;
                };
                if plain_text(cell).is_none() {
                    editable_name = false;
                }
                if let Some(text) = cell["effectiveValue"]["stringValue"]
                    .as_str()
                    .or_else(|| plain_text(cell))
                {
                    name.push(text);
                }
            }
            let key = if row_index < config.header_row {
                String::new()
            } else {
                name_key(&name.join(" "))
            };
            let cells = row
                .iter()
                .enumerate()
                .map(|(column, cell)| {
                    if !editable_name || columns.get(column).is_none_or(Option::is_none) {
                        Cell::Invalid
                    } else if protected
                        .iter()
                        .any(|range| contains(range, row_index, column))
                    {
                        Cell::Protected
                    } else {
                        checkbox(cell)
                    }
                })
                .collect();
            grid.push(Row { key, cells });
        }
        let title = input["properties"]["title"]
            .as_str()
            .ok_or("Missing workbook title")?;
        let tab = sheet["properties"]["title"]
            .as_str()
            .ok_or("Missing worksheet title")?;
        Ok(Grid {
            url: format!(
                "https://docs.google.com/spreadsheets/d/{}/edit#gid={}",
                config.spreadsheet_id, config.sheet_id
            ),
            title: title.into(),
            tab: tab.into(),
            columns,
            rows: grid,
            exceptions,
        })
    }
}

pub(crate) fn name_key(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .nfc()
        .collect()
}

fn plain_text(cell: &Value) -> Option<&str> {
    cell["userEnteredValue"]["stringValue"].as_str()
}

fn has_value(cell: &Value) -> bool {
    !cell["userEnteredValue"].is_null() || !cell["effectiveValue"].is_null()
}

fn cell_date(cell: &Value) -> Option<String> {
    let value = cell
        .get("effectiveValue")
        .or_else(|| cell.get("userEnteredValue"))?;
    if let Some(date) = value["stringValue"]
        .as_str()
        .map(str::trim)
        .filter(|date| schema::date(date))
    {
        return Some(date.into());
    }
    if cell["effectiveFormat"]["numberFormat"]["type"] != "DATE" {
        return None;
    }
    let serial = value["numberValue"].as_f64()?;
    if serial.fract() != 0.0 || !(1.0..=2_958_465.0).contains(&serial) {
        return None;
    }
    let base = NaiveDate::from_ymd_opt(1899, 12, 30)?;
    base.checked_add_days(chrono::Days::new(serial as u64))
        .map(|date| date.to_string())
}

fn checkbox(cell: &Value) -> Cell {
    let condition = &cell["dataValidation"]["condition"];
    if condition["type"] != "BOOLEAN"
        || condition
            .get("values")
            .is_some_and(|values| !values.as_array().is_some_and(Vec::is_empty))
    {
        return Cell::Invalid;
    }
    let value = cell["userEnteredValue"]["boolValue"].as_bool();
    if value.is_none() || value != cell["effectiveValue"]["boolValue"].as_bool() {
        return Cell::Invalid;
    }
    if value == Some(true) {
        Cell::Checked
    } else {
        Cell::Unchecked
    }
}

fn optional_array<'a>(input: &'a Value, key: &str) -> Result<&'a [Value]> {
    input
        .get(key)
        .map(|value| {
            value
                .as_array()
                .map(Vec::as_slice)
                .ok_or_else(|| "Invalid Sheets metadata".into())
        })
        .unwrap_or(Ok(&[]))
}

fn grid_rows(sheet: &Value) -> Result<Vec<&[Value]>> {
    let properties = &sheet["properties"]["gridProperties"];
    let rows = properties["rowCount"]
        .as_u64()
        .filter(|n| (1..=2000).contains(n))
        .ok_or("Sheets row limit exceeded")?;
    let columns = properties["columnCount"]
        .as_u64()
        .filter(|n| (1..=200).contains(n))
        .ok_or("Sheets column limit exceeded")?;
    let grids = optional_array(sheet, "data")?;
    if grids.len() != 1
        || ["startRow", "startColumn"]
            .iter()
            .any(|key| grids[0].get(key).is_some_and(|n| n.as_u64() != Some(0)))
    {
        return Err("Incomplete Sheets grid".into());
    }
    let grid = optional_array(&grids[0], "rowData")?;
    if grid.len() as u64 > rows {
        return Err("Invalid Sheets grid rows".into());
    }
    grid.iter()
        .map(|row| {
            let cells = optional_array(row, "values")?;
            if cells.len() as u64 > columns {
                return Err("Invalid Sheets grid columns".into());
            }
            Ok(cells)
        })
        .collect()
}

fn ranges<'a>(input: &'a Value, sheet: &'a Value) -> Result<Vec<&'a Value>> {
    optional_array(sheet, "protectedRanges")?
        .iter()
        .map(|protection| {
            if let Some(range) = protection.get("range").filter(|range| range.is_object()) {
                return Ok(range);
            }
            let id = protection["namedRangeId"]
                .as_str()
                .ok_or("Invalid Sheets protection")?;
            let range = optional_array(input, "namedRanges")?
                .iter()
                .find(|range| range["namedRangeId"] == id)
                .and_then(|entry| entry.get("range"))
                .filter(|range| range.is_object())
                .ok_or("Unresolved Sheets protection")?;
            Ok(range)
        })
        .collect()
}

fn contains(range: &Value, row: usize, column: usize) -> bool {
    let between = |coord: usize, start: &str, end: &str| {
        let coord = coord as u64;
        range[start].as_u64().is_none_or(|first| coord >= first)
            && range[end].as_u64().is_none_or(|past| coord < past)
    };
    between(row, "startRowIndex", "endRowIndex")
        && between(column, "startColumnIndex", "endColumnIndex")
}

async fn body(mut response: Response) -> Result<Value> {
    if !response.status().is_success() {
        return Err("Sheets provider returned unsuccessful status".into());
    }
    let mut buffer = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Incomplete Sheets response")?
    {
        if buffer.len() + chunk.len() > MAX_PROVIDER_BODY {
            return Err("Sheets provider response exceeds size limit".into());
        }
        buffer.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buffer).map_err(|_| "Invalid Sheets provider response".into())
}

#[cfg(test)]
mod tests;
