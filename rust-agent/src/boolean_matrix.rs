use std::collections::{BTreeMap, BTreeSet};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::NaiveDate;
use ring::digest::{SHA256, digest};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    Backend, Confirmation, Draft, Language, Name, Reply, Result, Tool, Turn, bounded, intent,
    matches, schema,
    sheets::{Cell, Grid, Position, Sheets, name_key},
};

pub(crate) const SKILL: &str = include_str!("skills/wartaq-attendance-sheets.md");
const MAX_CHANGES: usize = 1_000;

pub(crate) fn request(question: &str) -> bool {
    matches(
        r"(?i)\b(?:google sheets?|google spreadsheet|app to google|with (?:the )?sheet)\b|(?:غوغل|جوجل|قوقل)|(?:الشيت|شيت الحضور)",
        question,
    )
}

fn asks_to_apply(question: &str) -> bool {
    matches(
        r"(?i)\b(?:sync|synchronize|update|export|copy|fill|write|push|apply)\b|زامن|مزامنة|حدّ?ث|صدّر|تصدير|انسخ|عبّ?ي",
        question,
    ) && !matches(
        r"(?i)\b(?:compare|dry.run|review|read.only|preview only|from google|import|clear|uncheck|how to|how do|do not|don.t|without writing)\b|قارن|مقارنة|معاينة فقط|استورد|استيراد|من (?:غوغل|جوجل|الشيت)|امسح|أزل|كيف|شلون|بدون (?:كتابة|تعديل)|لا تزامن",
        question,
    )
}

pub fn attendance_matrix_tool() -> Tool {
    definition(
        Name::GetCourseAttendanceMatrix,
        "Read a complete bounded matrix of explicitly saved course attendance for current course members. Discover the course with list_courses. Supply from and through as ISO dates when applicable. Empty marks are unmarked.",
        json!({
            "courseId":{"type":"string","format":"uuid","maxLength":36},
            "from":{"type":"string","format":"date","maxLength":10},
            "through":{"type":"string","format":"date","maxLength":10}
        }),
        json!(["courseId"]),
    )
}

fn definition(name: Name, text: &str, properties: Value, required: Value) -> Tool {
    Tool {
        name: name.wire().into(),
        description: text.into(),
        input_schema: json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),
    }
}

pub(crate) fn definitions() -> impl Iterator<Item = Tool> {
    [
        definition(Name::ReadBooleanWorksheet, "Read metadata and checkbox coverage from the configured worksheet.", json!({}), json!([])),
        definition(Name::PreviewBooleanMatrix, "Compare the current keyed source matrix and worksheet by matching unique row keys and column dates. Select the source value that means checked. Use propose only when the user explicitly requests applying changes.", json!({
            "checkedValue":{"type":"string","minLength":1,"maxLength":32},
            "propose":{"type":"boolean"}
        }), json!(["checkedValue","propose"])),
        definition(Name::ApplyBooleanMatrix, "Apply a previously reviewed sparse checkbox update.", json!({
            "source":{"type":"object","properties": attendance_matrix_tool().input_schema["properties"],"required":["courseId"],"additionalProperties":false},
            "sourceDigest":{"type":"string","minLength":43,"maxLength":43},
            "gridDigest":{"type":"string","minLength":43,"maxLength":43},
            "checkedValue":{"type":"string","minLength":1,"maxLength":32},
            "count":{"type":"integer","minimum":1,"maximum":MAX_CHANGES}
        }), json!(["source","sourceDigest","gridDigest","checkedValue","count"])),
    ].into_iter()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Matrix {
    course_id: String,
    name: String,
    positive_value: String,
    value_options: Vec<String>,
    columns: Vec<String>,
    rows: Vec<SourceRow>,
}

#[derive(Deserialize)]
struct SourceRow {
    key: String,
    values: Vec<Option<(String, String)>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    source: Value,
    source_digest: String,
    grid_digest: String,
    checked_value: String,
    count: usize,
}

#[derive(Default)]
pub(crate) struct Evidence {
    source: Option<(Value, Value)>,
    grid: Option<Grid>,
}

impl Evidence {
    pub(crate) fn read_source(
        &mut self,
        sheets: &Sheets,
        mut args: Value,
        raw: Value,
    ) -> Result<Value> {
        let source = matrix(&args, &raw)?;
        if source.course_id != sheets.course_id() {
            return Err("No configured worksheet for course".into());
        }
        let summary = json!({"courseId":source.course_id, "name": label(&source.name), "recordedDates":source.columns,"activeRows":source.rows.len(), "positiveValue":source.positive_value});
        self.source = Some((args.take(), raw));
        Ok(summary)
    }

    pub(crate) fn read_grid(&mut self, grid: Grid) -> Value {
        let summary = json!({
            "title":label(&grid.title),
            "tab":label(&grid.tab),
            "datedColumns":grid.columns.iter().flatten().count(),
            "namedRows":grid.rows.iter().filter(|row| !row.key.is_empty()).count(),
        });
        self.grid = Some(grid);
        summary
    }

    pub(crate) fn preview(&self, args: &Value, question: &str, lang: Language) -> Result<Reply> {
        let (query, raw) = self
            .source
            .as_ref()
            .ok_or("Read a current source matrix first")?;
        let source = matrix(query, raw)?;
        let grid = self.grid.as_ref().ok_or("Read a current worksheet first")?;
        let checked_value = args["checkedValue"]
            .as_str()
            .ok_or("Missing comparison value")?;
        if checked_value != source.positive_value {
            return Err("Invalid positive value for the source".into());
        }
        let plan = compare(&source, grid, checked_value);
        let mut text = plan.text(&source, grid, query, lang);
        if plan.changes.is_empty() || args["propose"] != true || !asks_to_apply(question) {
            return Ok(Reply::Answer(text));
        }
        if plan.changes.len() > MAX_CHANGES {
            text.push_str(lang.text(
                "\nChoose a shorter date range to review changes.",
                "\nاختر نطاق تواريخ أقصر لمراجعة التغييرات.",
            ));
            return Ok(Reply::Answer(text));
        }
        text.push_str(lang.text(
            "\nConfirm to check these boxes.",
            "\nأكّد لتحديد هذه الخانات.",
        ));
        Ok(Reply::Approval {
            text,
            draft: Draft {
                name: Name::ApplyBooleanMatrix,
                args: serde_json::to_value(Plan {
                    source: query.clone(),
                    source_digest: fingerprint(raw)?,
                    grid_digest: fingerprint(grid)?,
                    checked_value: checked_value.into(),
                    count: plan.changes.len(),
                })?,
            },
        })
    }
}

/// Date scope on a one-day request always comes from the user's text. The model
/// can choose literal dates for a range only if the question contains them.
pub(crate) fn date_scope(args: &mut Value, question: &str, today: NaiveDate) -> Result<()> {
    let subject = intent::words(question);
    let subject = schema::regex(r"\bcompare\b|\b(?:قارن|مقارنة)\b")
        .ok_or("Date parser unavailable")?
        .replace_all(&subject, "");
    if let Some(date) = intent::exact_day(question, today) {
        args["from"] = json!(date);
        args["through"] = json!(date);
    } else {
        let normalized = crate::normalize_digits(question);
        let literal_dates: BTreeSet<_> = crate::date_spans(&normalized)
            .into_iter()
            .map(|(start, end)| &normalized[start..end])
            .filter(|date| schema::date(date))
            .collect();
        let bounds: BTreeSet<_> = args["from"]
            .as_str()
            .into_iter()
            .chain(args["through"].as_str())
            .collect();
        if !bounds.is_empty() && (bounds != literal_dates || bounds.len() != 2) {
            return Err("Use dates from the question for a range".into());
        }
        if args.get("from").is_none() && args.get("through").is_none() {
            if crate::date_spans(&normalized).is_empty()
                && !intent::range(&subject)
                && !intent::unclear_day(question, today)
            {
                args["through"] = json!(today.to_string());
            } else {
                return Err("Date range needs clarification".into());
            }
        }
    }
    Ok(())
}

pub(crate) async fn confirm(
    turn: &Turn<'_, impl Backend>,
    sheets: &Sheets,
    args: Value,
) -> Result<Confirmation> {
    let plan: Plan = serde_json::from_value(args)?;
    if plan.source["courseId"] != sheets.course_id() {
        return Ok(Confirmation::Conflict { attendance: false });
    }
    let token = sheets.token().await?;
    let grid = sheets.read(&token).await?;
    let raw = turn
        .backend
        .call(Name::GetCourseAttendanceMatrix.wire(), plan.source.clone())
        .await?;
    let source = matrix(&plan.source, &raw)?;
    if fingerprint(&grid)? != plan.grid_digest
        || fingerprint(&raw)? != plan.source_digest
        || source.positive_value != plan.checked_value
    {
        return Ok(Confirmation::Conflict { attendance: false });
    }
    let diff = compare(&source, &grid, &plan.checked_value);
    if diff.changes.len() != plan.count || !(1..=MAX_CHANGES).contains(&plan.count) {
        return Ok(Confirmation::Conflict { attendance: false });
    }
    let catalog = turn.catalog().await?;
    if !catalog
        .iter()
        .any(|tool| tool.name == Name::ApplyBooleanMatrix)
    {
        return Ok(Confirmation::AccessChanged);
    }
    turn.current()?;
    let readback = write_and_verify(sheets, &token, &grid, &diff.changes).await?;
    Ok(Confirmation::SheetReadback {
        expected: plan.count,
        verified: readback,
        url: grid.url,
    })
}

pub(crate) async fn sync(sheets: &Sheets, raw: Value) -> std::result::Result<usize, String> {
    const PRESENT: &str = "present";
    let source = matrix(&json!({"courseId":sheets.course_id()}), &raw)
        .map_err(|_| "Invalid attendance source matrix")?;
    if source.positive_value != PRESENT {
        return Err("Invalid attendance source matrix".into());
    }
    let token = sheets
        .token()
        .await
        .map_err(|_| "Sheets authorization failed")?;
    let grid = sheets
        .read(&token)
        .await
        .map_err(|_| "Sheets read failed")?;
    let mut diff = compare(&source, &grid, PRESENT);
    diff.changes.truncate(MAX_CHANGES);
    let count = diff.changes.len();
    if count == 0 {
        return Ok(0);
    }
    let readback = write_and_verify(sheets, &token, &grid, &diff.changes)
        .await
        .map_err(|_| "Attendance Sheets readback failed")?;
    if readback != count {
        return Err("Attendance Sheets update could not be verified".into());
    }
    Ok(readback)
}

async fn write_and_verify(
    sheets: &Sheets,
    token: &str,
    grid: &Grid,
    changes: &[Position],
) -> Result<usize> {
    let _acknowledgement = sheets.set_checked(token, changes).await;
    // The provider can commit even when the acknowledgement is lost.
    // Verify the exact coordinates and their current keys before reporting success.
    let verified = sheets.read(token).await?;
    Ok(changes
        .iter()
        .filter(|pos| {
            let Some(row) = verified.rows.get(pos.row) else {
                return false;
            };
            let Some(Some(date)) = verified.columns.get(pos.column) else {
                return false;
            };
            verified.url == grid.url
                && grid.rows[pos.row].key == row.key
                && verified
                    .rows
                    .iter()
                    .filter(|other| other.key == row.key)
                    .count()
                    == 1
                && grid.columns[pos.column].as_ref() == Some(date)
                && verified
                    .columns
                    .iter()
                    .flatten()
                    .filter(|other| *other == date)
                    .count()
                    == 1
                && row.cells.get(pos.column) == Some(&Cell::Checked)
                && !verified
                    .exceptions
                    .contains(&(row.key.clone(), date.clone()))
        })
        .count())
}

fn matrix(query: &Value, raw: &Value) -> Result<Matrix> {
    let source: Matrix = serde_json::from_value(raw.clone())?;
    let values: BTreeSet<_> = source.value_options.iter().collect();
    if query["courseId"] != source.course_id
        || !schema::uuid(&source.course_id)
        || !(1..=16).contains(&values.len())
        || values.len() != source.value_options.len()
        || !values.contains(&source.positive_value)
        || values.iter().any(|value| !crate::tools::safe_label(value))
        || source.columns.len() > 200
        || source.rows.len() > 1_000
        || source.columns.len() * source.rows.len() > 40_000
        || !source.columns.windows(2).all(|dates| dates[0] < dates[1])
        || !source.columns.iter().all(|date| {
            schema::date(date)
                && query["from"]
                    .as_str()
                    .is_none_or(|from| date.as_str() >= from)
                && query["through"]
                    .as_str()
                    .is_none_or(|through| date.as_str() <= through)
        })
        || source.rows.iter().any(|row| {
            row.values.len() != source.columns.len()
                || row.key.len() > 1000
                || row.values.iter().flatten().any(|(value, version)| {
                    !values.contains(value) || version.is_empty() || version.len() > 100
                })
        })
    {
        return Err("Invalid or incomplete source matrix".into());
    }
    Ok(source)
}

fn fingerprint(value: &impl Serialize) -> Result<String> {
    let serialized = serde_json::to_vec(value)?;
    Ok(URL_SAFE_NO_PAD.encode(digest(&SHA256, &serialized).as_ref()))
}

fn label(input: &str) -> String {
    // Workbook labels are untrusted presentation text.
    let clean: String = input
        .chars()
        .filter(|ch| !ch.is_control() && !matches!(*ch, '<' | '>'))
        .collect();
    if crate::has_private_input(&clean) {
        String::new()
    } else {
        bounded(&clean, 160)
    }
}

#[derive(Default)]
struct Comparison {
    changes: Vec<Position>,
    unmatched_rows: usize,
    unmatched_columns: usize,
    missing_targets: usize,
    exceptions: usize,
    preserved_checks: usize,
    counts: BTreeMap<String, usize>,
    change_dates: BTreeSet<String>,
}

fn index(keys: impl Iterator<Item = (usize, String)>) -> BTreeMap<String, Option<usize>> {
    let mut index = BTreeMap::new();
    for (position, key) in keys.filter(|(_, key)| !key.is_empty()) {
        index
            .entry(key)
            .and_modify(|previous| *previous = None)
            .or_insert(Some(position));
    }
    index
}

fn compare(source: &Matrix, grid: &Grid, checked_value: &str) -> Comparison {
    let source_keys: Vec<_> = source.rows.iter().map(|row| name_key(&row.key)).collect();
    let source_index = index(source_keys.iter().cloned().enumerate());
    let target_index = index(
        grid.rows
            .iter()
            .enumerate()
            .map(|(i, row)| (i, row.key.clone())),
    );
    let target_columns = index(
        grid.columns
            .iter()
            .enumerate()
            .filter_map(|(i, date)| Some((i, date.as_ref()?.clone()))),
    );
    let columns: Vec<_> = source
        .columns
        .iter()
        .map(|key| target_columns.get(key).copied().flatten())
        .collect();
    let mut plan = Comparison {
        unmatched_columns: columns.iter().filter(|column| column.is_none()).count(),
        ..Comparison::default()
    };
    for (source_row, key) in source.rows.iter().zip(source_keys) {
        let target_row = source_index
            .get(&key)
            .copied()
            .flatten()
            .and_then(|_| target_index.get(&key).copied().flatten());
        if target_row.is_none() {
            plan.unmatched_rows += 1;
        }
        for (i, value) in source_row.values.iter().enumerate() {
            let Some((value, _version)) = value else {
                continue;
            };
            *plan.counts.entry(value.clone()).or_default() += 1;
            let (Some(row), Some(column)) = (target_row, columns[i]) else {
                continue;
            };
            let date = &source.columns[i];
            if grid.exceptions.contains(&(key.clone(), date.clone())) {
                plan.exceptions += 1;
                continue;
            }
            match grid.rows[row].cells.get(column).unwrap_or(&Cell::Invalid) {
                Cell::Unchecked if value == checked_value => {
                    plan.changes.push(Position { row, column });
                    plan.change_dates.insert(date.clone());
                }
                Cell::Checked if value != checked_value => plan.preserved_checks += 1,
                Cell::Protected => plan.exceptions += 1,
                Cell::Invalid if value == checked_value => plan.missing_targets += 1,
                _ => {}
            }
        }
    }
    plan
}

impl Comparison {
    fn text(&self, source: &Matrix, grid: &Grid, query: &Value, lang: Language) -> String {
        let dates = |days: &BTreeSet<String>| match (days.first(), days.last()) {
            (Some(start), Some(end)) if start != end => format!(
                "{start} … {end} ({} {})",
                days.len(),
                lang.text("dates", "تواريخ")
            ),
            (Some(date), _) => date.to_owned(),
            _ => lang.text("None", "لا يوجد").into(),
        };
        let coverage = if source.columns.is_empty() {
            let from = query["from"].as_str().unwrap_or_default();
            let through = query["through"].as_str().unwrap_or_default();
            format!(
                "{} {from} {through}",
                lang.text("No recorded dates", "لا تواريخ مسجّلة")
            )
        } else {
            dates(&source.columns.iter().cloned().collect())
        };
        let mark_counts = source
            .value_options
            .iter()
            .map(|value| {
                format!(
                    "{} {}",
                    self.counts.get(value).copied().unwrap_or_default(),
                    crate::tools::field(value, lang),
                )
            })
            .collect::<Vec<_>>()
            .join(" · ");
        format!(
            "{} · {} / {}\n{}\n{} {}\n{}\n{} {} · {} {} · {} {} · {} {} · {} {}",
            label(&source.name),
            label(&grid.title),
            label(&grid.tab),
            grid.url,
            lang.text("Recorded dates", "التواريخ المسجّلة"),
            coverage,
            mark_counts,
            self.changes.len(),
            lang.text("boxes to check", "خانة للتحديد"),
            self.preserved_checks,
            lang.text("existing checks to keep", "خانة محددة ستبقى"),
            self.exceptions,
            lang.text("protected or excepted cells", "خانة محمية أو مستثناة"),
            self.unmatched_rows + self.missing_targets,
            lang.text("unmatched rows or invalid cells", "صف أو خانة غير مطابقة"),
            self.unmatched_columns,
            lang.text("unmatched dates", "تاريخ غير مطابق"),
        ) + &if self.changes.is_empty() {
            String::new()
        } else {
            format!(
                "\n{} {}",
                lang.text("Change dates", "تواريخ التغيير"),
                dates(&self.change_dates)
            )
        }
    }
}
