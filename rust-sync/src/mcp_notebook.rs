use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::{Value, json};
use wartaq_common::{normalize_name, rank_by_name};

use crate::ledger;

pub(crate) fn directory_filter(args: &Value) -> Result<Value, ()> {
    let query = match args.get("query") {
        Some(query) => query
            .as_str()
            .map(ledger::js_trim)
            .filter(|query| query.encode_utf16().count() <= 200)
            .ok_or(())?,
        None => "",
    };
    // Accept the retired directory filter for existing clients.
    choice(args, "status", "all", &["all", "active", "inactive"])?;
    let course = optional_uuid(args, "courseId")?;
    let offset = integer(args, "offset", 0, 0, 9_007_199_254_740_991)?;
    let limit = integer(args, "limit", 20, 1, 50)?;
    Ok(json!({"query":query,"courseId":course,"offset":offset,"limit":limit}))
}

pub(crate) fn details_filter(args: &Value) -> Result<Value, ()> {
    let student = optional_uuid(args, "studentId")?.ok_or(())?;
    let course = optional_uuid(args, "courseId")?;
    let (from, through) = date_range(args)?;
    Ok(json!({"studentId":student,"courseId":course,"from":from,"through":through}))
}

pub(crate) fn attendance_filter(args: &Value) -> Result<Value, ()> {
    let course = args["courseId"]
        .as_str()
        .filter(|course| *course == "none" || ledger::valid_uuid(course))
        .ok_or(())?;
    let date = optional_date(args, "date")?;
    let view = choice(args, "view", "session", &["session", "overview", "chart"])?;
    let language = choice(args, "language", "en", &["en", "ar"])?;
    Ok(json!({"courseId":course,"date":date,"view":view,"language":language}))
}

pub(crate) fn matrix_filter(args: &Value) -> Result<Value, ()> {
    let fields = args.as_object().ok_or(())?;
    if fields
        .keys()
        .any(|key| !matches!(key.as_str(), "courseId" | "from" | "through"))
    {
        return Err(());
    }
    optional_uuid(args, "courseId")?.ok_or(())?;
    date_range(args)?;
    Ok(args.clone())
}

fn optional_date<'a>(args: &'a Value, field: &str) -> Result<Option<&'a str>, ()> {
    args.get(field)
        .map(|value| value.as_str().filter(|date| ledger::date(date)).ok_or(()))
        .transpose()
}

fn date_range(args: &Value) -> Result<(Option<&str>, Option<&str>), ()> {
    let from = optional_date(args, "from")?;
    let through = optional_date(args, "through")?;
    if matches!((from, through), (Some(from), Some(through)) if from > through) {
        return Err(());
    }
    Ok((from, through))
}

fn in_date_range(filter: &Value, date: &str) -> bool {
    filter["from"].as_str().is_none_or(|from| date >= from)
        && filter["through"]
            .as_str()
            .is_none_or(|through| date <= through)
}

pub(crate) fn choice<'a>(
    args: &'a Value,
    key: &str,
    default: &'a str,
    choices: &[&str],
) -> Result<&'a str, ()> {
    match args.get(key) {
        Some(value) => value
            .as_str()
            .filter(|value| choices.contains(value))
            .ok_or(()),
        None => Ok(default),
    }
}

pub(crate) fn optional_uuid<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, ()> {
    args.get(key)
        .map(|value| {
            value
                .as_str()
                .filter(|value| ledger::valid_uuid(value))
                .ok_or(())
        })
        .transpose()
}

pub(crate) fn integer(
    args: &Value,
    key: &str,
    default: u64,
    min: u64,
    max: u64,
) -> Result<u64, ()> {
    match args.get(key) {
        Some(number) => number
            .as_f64()
            .filter(|number| number.fract() == 0.0 && (min as f64..=max as f64).contains(number))
            .map(|number| number as u64)
            .ok_or(()),
        None => Ok(default),
    }
}

pub(crate) fn array<'a>(value: &'a Value, key: &str) -> Result<&'a [Value], &'static str> {
    value[key]
        .as_array()
        .map(Vec::as_slice)
        .ok_or("Invalid response")
}

pub(crate) fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

pub(crate) fn list_courses(snapshot: &Value, date: Option<&str>) -> Result<Value, &'static str> {
    let courses = array(snapshot, "courses")?;
    let recorded = if let Some(date) = date {
        let projection = Projection::new(snapshot)?;
        let saved = projection
            .course_dates
            .into_iter()
            .filter_map(|(course, dates)| dates.contains(date).then_some(course));
        let peers = projection
            .memberships
            .into_values()
            .filter_map(|membership| {
                (membership.active && membership.peer_dates.contains(date))
                    .then_some(membership.course)
            });
        Some(saved.chain(peers).collect::<HashSet<_>>())
    } else {
        None
    };
    let mut result = Vec::with_capacity(courses.len());
    for course in courses {
        let id = course.get("id").ok_or("Invalid response")?;
        let name = course.get("name").ok_or("Invalid response")?;
        let open = course.get("open").ok_or("Invalid response")?;
        let mut item = json!({"id":id,"name":name,"open":open});
        if let Some(recorded) = &recorded {
            item["recordedOnDate"] = json!(id.as_str().is_some_and(|id| recorded.contains(id)));
        }
        result.push(item);
    }
    Ok(json!(result))
}

pub(crate) fn find_students(snapshot: &Value, filter: &Value) -> Result<Value, &'static str> {
    let selected = filter["courseId"].as_str();
    let courses: HashMap<_, _> = array(snapshot, "courses")?
        .iter()
        .map(|course| (string(course, "id"), course))
        .collect();
    if selected.is_some_and(|id| !courses.contains_key(id)) {
        return Err("Course not found");
    }
    let mut memberships: HashMap<_, Vec<_>> = HashMap::new();
    for item in array(snapshot, "enrollments")? {
        let course = string(item, "courseId");
        if selected.is_none_or(|id| course == id && item["active"] == true)
            && let Some(data) = courses.get(course)
        {
            memberships
                .entry(string(item, "studentId"))
                .or_default()
                .push((item, *data));
        }
    }
    let eligible = array(snapshot, "students")?.iter().filter(|student| {
        let id = string(student, "studentId");
        selected.is_none() || memberships.contains_key(id)
    });
    let matches = rank_students(eligible, string(filter, "query"));
    let offset = filter["offset"].as_u64().ok_or("Invalid response")? as usize;
    let limit = filter["limit"].as_u64().ok_or("Invalid response")? as usize;
    let total = matches.len();
    let students: Vec<_> = matches
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|student| {
            let id = string(student, "studentId");
            let entries = memberships.get(id).map_or(&[][..], Vec::as_slice);
            let level = if selected.is_some() {
                entries.first().map_or("", |(entry, _)| string(entry, "level"))
            } else {
                string(student, "group")
            };
            let courses: Vec<_> = entries.iter().map(|(entry, course)| json!({
                "courseId":entry["courseId"],"enrollmentId":entry["id"],"name":course["name"],
                "open":course["open"].as_bool().unwrap_or(true),"active":entry["active"],"level":entry["level"]
            })).collect();
            json!({"studentId":id,"name":student["name"],"active":true,"level":level,"courses":courses})
        })
        .collect();
    Ok(json!({"total":total,"offset":offset,"students":students}))
}

pub(crate) fn rank_students<'a>(
    students: impl Iterator<Item = &'a Value>,
    query: &str,
) -> Vec<&'a Value> {
    rank_by_name(students, query, |student| string(student, "name"))
}

struct Mark<'a> {
    event: &'a Value,
    value: Option<Value>,
}

type MarkKey<'a> = (&'a str, &'a str, &'a str);

struct Membership<'a> {
    student: &'a str,
    course: &'a str,
    active: bool,
    peer_dates: BTreeSet<&'a str>,
}

pub(crate) struct AttendanceMark<'a> {
    pub(crate) student: &'a str,
    pub(crate) enrollment: &'a str,
    pub(crate) date: &'a str,
    pub(crate) status: &'a str,
    saved: Option<(&'a Value, &'a Value)>,
}

impl AttendanceMark<'_> {
    fn value(&self) -> Value {
        self.saved.map_or_else(
            || json!({"kind":"attendance","studentId":self.student,"enrollmentId":self.enrollment,"date":self.date,"status":"absent"}),
            |(_, value)| value.clone(),
        )
    }

    fn event(&self) -> Option<&Value> {
        self.saved.map(|(event, _)| event)
    }
}

pub(crate) struct Projection<'a> {
    marks: Vec<Mark<'a>>,
    versions: HashMap<MarkKey<'a>, usize>,
    notes: Vec<&'a Value>,
    memberships: BTreeMap<&'a str, Membership<'a>>,
    course_dates: HashMap<&'a str, BTreeSet<&'a str>>,
}

impl<'a> Projection<'a> {
    pub(crate) fn new(snapshot: &'a Value) -> Result<Self, &'static str> {
        let mut seen = HashMap::<&str, &str>::new();
        let mut reversed = HashSet::new();
        let mut ordered = Vec::new();
        for event in array(snapshot, "events")? {
            let id = string(event, "id");
            if seen.contains_key(id) {
                continue;
            }
            if event["payload"]["kind"] == "reversal"
                && let Some(kind) = seen.get(string(&event["payload"], "targetId"))
                && *kind != "reversal"
            {
                reversed.insert(string(&event["payload"], "targetId"));
            }
            seen.insert(id, string(&event["payload"], "kind"));
            ordered.push(event);
        }
        let mut marks = Vec::new();
        let mut versions = HashMap::new();
        let mut notes = Vec::new();
        for event in ordered
            .into_iter()
            .filter(|event| !reversed.contains(string(event, "id")))
        {
            let payload = &event["payload"];
            match string(payload, "kind") {
                "attendance" => {
                    let key = (
                        string(payload, "studentId"),
                        string(payload, "enrollmentId"),
                        string(payload, "date"),
                    );
                    let value = payload["status"].as_str().map(|status| {
                        let mut value = payload.clone();
                        if matches!(status, "early" | "late") {
                            value["status"] = json!("present");
                        }
                        value
                    });
                    let marked = Mark { event, value };
                    let position = *versions.entry(key).or_insert(marks.len());
                    if position == marks.len() {
                        marks.push(marked);
                    } else {
                        marks[position] = marked;
                    }
                }
                "note" => notes.push(event),
                _ => {}
            }
        }
        let visible_students: HashSet<_> = array(snapshot, "students")?
            .iter()
            .map(|student| string(student, "studentId"))
            .collect();
        let memberships: BTreeMap<_, _> = array(snapshot, "enrollments")?
            .iter()
            .map(|entry| {
                let id = string(entry, "id");
                let student = string(entry, "studentId");
                let active = entry["active"] == true && visible_students.contains(student);
                let peer_dates = snapshot["peerSessionDates"][id]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .filter(|date| ledger::date(date))
                    .collect();
                (
                    id,
                    Membership {
                        student,
                        course: string(entry, "courseId"),
                        active,
                        peer_dates,
                    },
                )
            })
            .collect();
        let mut course_dates = HashMap::<_, BTreeSet<_>>::new();
        for (&(student, enrollment, date), &index) in &versions {
            if marks[index].value.is_some()
                && let Some(membership) = memberships.get(enrollment)
                && membership.student == student
            {
                course_dates
                    .entry(membership.course)
                    .or_default()
                    .insert(date);
            }
        }
        Ok(Self {
            marks,
            versions,
            notes,
            memberships,
            course_dates,
        })
    }

    pub(crate) fn attendance<'b>(
        &'b self,
        course: Option<&'b str>,
        student: Option<&'b str>,
    ) -> impl Iterator<Item = AttendanceMark<'b>> + 'b {
        let saved = self
            .marks
            .iter()
            .filter_map(|mark| mark.value.as_ref().map(|value| (mark.event, value)))
            .filter_map(move |(event, value)| {
                let student_id = string(value, "studentId");
                let enrollment = string(value, "enrollmentId");
                let matches_course = match course {
                    None => true,
                    Some("none") => enrollment.is_empty(),
                    Some(course) => self.memberships.get(enrollment).is_some_and(|membership| {
                        membership.course == course && membership.student == student_id
                    }),
                };
                (matches_course && student.is_none_or(|id| id == student_id)).then(|| {
                    AttendanceMark {
                        student: student_id,
                        enrollment,
                        date: string(value, "date"),
                        status: string(value, "status"),
                        saved: Some((event, value)),
                    }
                })
            });
        let inferred = self
            .memberships
            .iter()
            .filter(move |(_, membership)| {
                membership.active
                    && course.is_none_or(|id| id == membership.course)
                    && student.is_none_or(|id| id == membership.student)
            })
            .flat_map(move |(&enrollment, membership)| {
                let dates = self.course_dates.get(membership.course);
                let all_dates = dates.into_iter().flatten().chain(
                    membership
                        .peer_dates
                        .iter()
                        .filter(move |date| dates.is_none_or(|dates| !dates.contains(*date))),
                );
                all_dates.filter_map(move |&date| {
                    self.version((membership.student, enrollment, date))
                        .is_none_or(|mark| mark.value.is_none())
                        .then_some(AttendanceMark {
                            student: membership.student,
                            enrollment,
                            date,
                            status: "absent",
                            saved: None,
                        })
                })
            });
        saved.chain(inferred)
    }

    fn has_session(&self, enrollment: &str, date: &str) -> bool {
        self.memberships.get(enrollment).is_some_and(|membership| {
            membership.active
                && (membership.peer_dates.contains(date)
                    || self
                        .course_dates
                        .get(membership.course)
                        .is_some_and(|dates| dates.contains(date)))
        })
    }

    fn version(&self, key: MarkKey<'_>) -> Option<&Mark<'a>> {
        self.versions
            .get(&key)
            .and_then(|position| self.marks.get(*position))
    }
}

pub(crate) fn attendance_summary(snapshot: &Value) -> Result<Value, &'static str> {
    let projection = Projection::new(snapshot)?;
    let attendance: Vec<_> = projection
        .attendance(None, None)
        .map(|mark| json!({"event":mark.event(),"value":mark.value()}))
        .collect();
    let notes: Vec<_> = projection
        .notes
        .iter()
        .map(|event| json!({"event":event,"value":event["payload"]}))
        .collect();
    Ok(
        json!({"students":snapshot["students"],"courses":snapshot["courses"],"enrollments":snapshot["enrollments"],"attendance":attendance,"notes":notes}),
    )
}

/// Complete active membership and explicit effective marks for a bounded date selection.
pub(crate) fn attendance_matrix(snapshot: &Value, filter: &Value) -> Result<Value, &'static str> {
    let course_id = string(filter, "courseId");
    let course = array(snapshot, "courses")?
        .iter()
        .find(|course| course["id"] == course_id)
        .ok_or("Course not found")?;
    let projection = Projection::new(snapshot)?;
    let dates: Vec<_> = projection
        .course_dates
        .get(course_id)
        .into_iter()
        .flatten()
        .copied()
        .filter(|date| in_date_range(filter, date))
        .collect();
    let students: HashMap<_, _> = array(snapshot, "students")?
        .iter()
        .map(|student| (string(student, "studentId"), student))
        .collect();
    let enrollments: Vec<_> = array(snapshot, "enrollments")?
        .iter()
        .filter(|entry| entry["courseId"] == course_id && entry["active"] == true)
        .filter_map(|entry| {
            Some((
                string(entry, "id"),
                students.get(string(entry, "studentId"))?,
            ))
        })
        .collect();
    if dates.len() > 200 || enrollments.len() > 1_000 || dates.len() * enrollments.len() > 40_000 {
        return Err("Attendance matrix exceeds limit");
    }
    let rows: Vec<_> = enrollments
        .into_iter()
        .map(|(enrollment, student)| {
            let id = string(student, "studentId");
            let marks: Vec<_> = dates
                .iter()
                .map(|date| {
                    projection
                        .version((id, enrollment, date))
                        .and_then(|record| {
                            let value = record.value.as_ref()?;
                            Some(json!([value["status"], record.event["id"]]))
                        })
                })
                .collect();
            let name = format!(
                "{} {}",
                string(student, "firstName"),
                string(student, "lastName")
            );
            json!({"key":name.trim(),"rowId":id,"recordId":enrollment,"values":marks})
        })
        .collect();
    Ok(
        json!({"courseId":course_id,"name":course["name"],"positiveValue":"present",
            "valueOptions":["present","absent","excused"],"columns":dates,"rows":rows}),
    )
}

pub(crate) fn student_details(snapshot: &Value, filter: &Value) -> Result<Value, &'static str> {
    let id = string(filter, "studentId");
    let selected_course = filter["courseId"].as_str();
    let courses = array(snapshot, "courses")?;
    let mut student = array(snapshot, "students")?
        .iter()
        .find(|student| student["studentId"] == id)
        .cloned()
        .ok_or("Student or course not found")?;
    let enrollments: Vec<_> = array(snapshot, "enrollments")?
        .iter()
        .filter(|item| item["studentId"] == id)
        .collect();
    let selected = if let Some(course_id) = selected_course {
        if !courses.iter().any(|course| course["id"] == course_id) {
            return Err("Student or course not found");
        }
        Some(
            enrollments
                .iter()
                .copied()
                .find(|item| item["courseId"] == course_id)
                .ok_or("Student or course not found")?,
        )
    } else {
        None
    };
    let group = student
        .as_object_mut()
        .ok_or("Invalid response")?
        .remove("group")
        .unwrap_or_else(|| json!(""));
    let level = selected.map_or(group, |item| item["level"].clone());
    let projection = Projection::new(snapshot)?;
    let course_names: HashMap<_, _> = courses
        .iter()
        .map(|course| (string(course, "id"), string(course, "name")))
        .collect();
    let by_enrollment: HashMap<_, _> = enrollments
        .iter()
        .map(|item| (string(item, "id"), string(item, "courseId")))
        .collect();
    let mut total = Counts::default();
    let mut counts = HashMap::<_, Counts>::new();
    let mut marks: Vec<_> = projection
        .attendance(selected_course, Some(id))
        .filter(|mark| in_date_range(filter, mark.date))
        .collect();
    marks.sort_by(|a, b| {
        b.date
            .cmp(a.date)
            .then_with(|| a.enrollment.cmp(b.enrollment))
    });
    let attendance: Vec<_> = marks
        .into_iter()
        .map(|mark| {
            let event = mark.event();
            let course_id = by_enrollment.get(mark.enrollment).copied();
            total.record(mark.status);
            if course_id.is_some() {
                counts
                    .entry(mark.enrollment)
                    .or_default()
                    .record(mark.status);
            }
            let mut value = mark.value();
            value["eventId"] = json!(event.map(|event| &event["id"]));
            value["courseId"] = json!(course_id);
            value["courseName"] = json!(course_id.and_then(|id| course_names.get(id)));
            value["inferred"] = json!(event.is_none());
            value
        })
        .collect();
    let courses: Vec<_> = enrollments.into_iter().map(|item| {
        let course_id = string(item, "courseId");
        let name = course_names.get(course_id).copied().unwrap_or_default();
        let mut course = json!({"enrollmentId":item["id"],"courseId":course_id,"name":name,"active":item["active"]});
        if selected_course.is_none_or(|id| id == course_id) {
            course["level"] = item["level"].clone();
            course["attendanceSummary"] = counts.remove(string(item, "id")).unwrap_or_default().student_summary();
        }
        course
    }).collect();
    let with_id = |event: &Value, payload: &Value| {
        let mut payload = payload.clone();
        payload["eventId"] = event["id"].clone();
        payload
    };
    let notes: Vec<_> = projection
        .notes
        .iter()
        .filter(|event| event["payload"]["studentId"] == id)
        .map(|event| with_id(event, &event["payload"]))
        .collect();
    Ok(
        json!({"student":student,"level":level,"courses":courses,"attendance":attendance,"attendanceSummary":total.student_summary(),"notes":notes}),
    )
}

#[derive(Default)]
struct Counts {
    present: usize,
    present_through_date: usize,
    absent: usize,
    excused: usize,
    notes: usize,
}

impl Counts {
    fn record(&mut self, status: &str) {
        match status {
            "present" => self.present += 1,
            "absent" => self.absent += 1,
            "excused" => self.excused += 1,
            _ => {}
        }
    }

    fn marked(&self) -> usize {
        self.present + self.absent + self.excused
    }

    fn student_summary(&self) -> Value {
        let total = self.marked();
        let rate = (total > 0).then(|| (self.present * 100 + total / 2) / total);
        json!({"present":self.present,"absent":self.absent,"excused":self.excused,"total":total,"rate":rate})
    }

    fn rate(&self) -> Option<f64> {
        let marked = self.marked();
        (marked > 0).then(|| self.present as f64 / marked as f64)
    }
}

fn compare_names(left: &Value, right: &Value) -> std::cmp::Ordering {
    let a = string(left, "name");
    let b = string(right, "name");
    normalize_name(a)
        .cmp(&normalize_name(b))
        .then_with(|| a.cmp(b))
}

pub(crate) fn attendance_view(
    snapshot: &Value,
    filter: &Value,
    origin: &str,
) -> Result<Value, &'static str> {
    let course_id = string(filter, "courseId");
    let date = filter["date"].as_str().ok_or("Missing session date")?;
    let view = string(filter, "view");
    let ar = filter["language"] == "ar";
    let course = array(snapshot, "courses")?
        .iter()
        .find(|course| course["id"] == course_id);
    if course_id != "none" && course.is_none() {
        return Err("Course not found");
    }
    let mut summary_url = url::Url::parse(origin).map_err(|_| "Invalid origin")?;
    summary_url.query_pairs_mut().extend_pairs([
        ("page", "app"),
        ("tab", if view == "chart" { "charts" } else { "summary" }),
        ("course", course_id),
    ]);
    let enrollments: HashMap<_, _> = array(snapshot, "enrollments")?
        .iter()
        .filter(|item| item["courseId"] == course_id)
        .map(|item| (string(item, "studentId"), item))
        .collect();
    let mut students: Vec<_> = array(snapshot, "students")?
        .iter()
        .filter(|item| course_id == "none" || enrollments.contains_key(string(item, "studentId")))
        .collect();
    students.sort_by(|a, b| {
        compare_names(a, b).then_with(|| string(a, "studentId").cmp(string(b, "studentId")))
    });
    let projection = Projection::new(snapshot)?;
    let active = || {
        students.iter().copied().filter(|item| {
            enrollments
                .get(string(item, "studentId"))
                .is_none_or(|item| item["active"] == true)
        })
    };
    let session = || {
        let rows: Vec<_> = active().map(|student| {
            let id = string(student, "studentId");
            let enrollment = enrollments.get(id).copied().unwrap_or(&Value::Null);
            let enrollment_id = string(enrollment, "id");
            let record = projection.version((id, enrollment_id, date));
            let saved = record.and_then(|record| record.value.as_ref());
            let saved_status = saved.map_or("unmarked", |value| string(value, "status"));
            let status = if saved.is_none() && projection.has_session(enrollment_id, date) {
                "absent"
            } else {
                saved_status
            };
            json!({"studentId":id,"name":student["name"],"enrollmentId":enrollment["id"],"level":enrollment.get("level").unwrap_or(&student["group"]),"teacherId":enrollment["teacherId"],"teacherName":enrollment["teacherName"],"status":status,"savedStatus":saved_status,"eventId":record.map(|record| &record.event["id"])})
        }).collect();
        let marked = rows
            .iter()
            .filter(|row| row["savedStatus"] != "unmarked")
            .count();
        json!({
            "course":course.map(|course| json!({"id":course["id"],"name":course["name"],"open":course["open"]})),
            "date":date,"sessionCounts":{"marked":marked,"unmarked":rows.len()-marked},"session":rows
        })
    };
    if view == "session" {
        return Ok(session());
    }

    let mut records = HashMap::new();
    let mut dates = BTreeMap::<_, Counts>::new();
    let mut totals: HashMap<_, Counts> = students
        .iter()
        .map(|student| (string(student, "studentId"), Counts::default()))
        .collect();
    for mark in projection.attendance(Some(course_id), None) {
        records.insert((mark.student, mark.date), mark.status);
        if let Some(count) = totals.get_mut(mark.student) {
            count.record(mark.status);
            if mark.status == "present" && mark.date <= date {
                count.present_through_date += 1;
            }
            dates.entry(mark.date).or_default().record(mark.status);
        }
    }
    if view == "chart" {
        let mut sorted: Vec<_> = students
            .iter()
            .map(|item| &totals[string(item, "studentId")])
            .collect();
        sorted.sort_by(|a, b| {
            b.rate()
                .unwrap_or(-1.0)
                .total_cmp(&a.rate().unwrap_or(-1.0))
        });
        let chart: Vec<_> = sorted
            .iter()
            .enumerate()
            .map(|(index, count)| {
                let label = format!(
                    "{} {}",
                    if ar { "طالب" } else { "Student" },
                    format_count(index + 1, ar)
                );
                let rate = count.rate();
                let evidence = rate.map_or_else(
                    || if ar { "لا سجلات" } else { "No records" }.to_owned(),
                    |rate| {
                        format!(
                            "{} ({}/{})",
                            format_percent(rate, ar),
                            format_count(count.present, ar),
                            format_count(count.marked(), ar)
                        )
                    },
                );
                json!({"label":label,"rate":rate,"evidence":evidence})
            })
            .collect();
        return Ok(json!({"summaryUrl":summary_url.as_str(),"chart":chart}));
    }
    for event in &projection.notes {
        if let Some(count) = totals.get_mut(string(&event["payload"], "studentId")) {
            count.notes += 1;
        }
    }
    let mut result = session();
    let recent_dates: Vec<_> = {
        let ordered: BTreeSet<_> = records
            .keys()
            .map(|(_, day)| *day)
            .filter(|day| *day <= date)
            .collect();
        let mut recent: Vec<_> = ordered.into_iter().rev().take(6).collect();
        recent.reverse();
        recent
    };
    let mut follow_up: Vec<_> = active().filter_map(|student| {
        let id = string(student, "studentId");
        let marks: Vec<_> = recent_dates.iter().map(|day| records.get(&(id, day)).copied().unwrap_or("unmarked")).collect();
        let absences = marks.iter().filter(|mark| **mark == "absent").count();
        (absences > 0).then(|| (absences, json!({"studentId":id,"name":student["name"],"marks":marks,"absences":absences})))
    }).collect();
    follow_up.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| compare_names(&a.1, &b.1)));
    let mut breakdown: Vec<_> = dates.into_iter().collect();
    breakdown.sort_by(|a, b| b.1.absent.cmp(&a.1.absent).then_with(|| b.0.cmp(a.0)));
    result["summaryUrl"] = json!(summary_url.as_str());
    result["recentDates"] = json!(recent_dates);
    result["followUp"] = json!(
        follow_up
            .into_iter()
            .map(|(_, row)| row)
            .collect::<Vec<_>>()
    );
    result["breakdown"] = json!(breakdown.into_iter().map(|(date, count)| json!({"date":date,"present":count.present,"absent":count.absent,"excused":count.excused})).collect::<Vec<_>>());
    result["totals"] = json!(students.into_iter().map(|student| {
        let id = string(student, "studentId");
        let enrollment = enrollments.get(id).copied().unwrap_or(&Value::Null);
        let count = &totals[id];
        json!({"studentId":id,"name":student["name"],"enrollmentId":enrollment["id"],"active":true,"membershipActive":enrollment["active"],"present":count.present,"presentThroughDate":count.present_through_date,"absent":count.absent,"excused":count.excused,"notes":count.notes,"rate":count.rate()})
    }).collect::<Vec<_>>());
    Ok(result)
}

fn format_count(count: usize, ar: bool) -> String {
    let digits = count.to_string();
    let mut text = String::new();
    for (index, digit) in digits.bytes().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push(if ar { '٬' } else { ',' });
        }
        text.push(if ar {
            char::from_u32('٠' as u32 + u32::from(digit - b'0')).unwrap()
        } else {
            char::from(digit)
        });
    }
    text
}

fn format_percent(rate: f64, ar: bool) -> String {
    let tenths = (rate * 1000.0).round() as usize;
    let mut text = format_count(tenths / 10, ar);
    if !tenths.is_multiple_of(10) {
        text.push(if ar { '٫' } else { '.' });
        text.push_str(&format_count(tenths % 10, ar));
    }
    text.push_str(if ar { "٪\u{061c}" } else { "%" });
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn course_reads_infer_only_eligible_absences_and_keep_saved_versions() {
        let past = "2026-01-03";
        let cleared = "2026-01-04";
        let reversed = "2026-01-05";
        let future = "2030-01-01";
        let peer_only = "2031-02-01";
        let student = |id, name, active| json!({"studentId":id,"name":name,"active":active});
        let entry = |id, student, course, active| json!({"id":id,"studentId":student,"courseId":course,"active":active,"level":""});
        let mark = |id, student, enrollment, day, status: Option<&str>| json!({"id":id,"payload":{"kind":"attendance","studentId":student,"enrollmentId":enrollment,"date":day,"status":status}});
        let snapshot = json!({
            "courses":[{"id":"course","name":"Course","open":true},{"id":"other","name":"Other"}],
            "students":[
                student("source","A",true),student("unchecked","B",true),student("empty","C",true),
                student("withdrawn","D",true),student("inactive","E",false)
            ],
            "enrollments":[
                entry("a","source","course",true),entry("b","unchecked","course",true),
                entry("c","empty","course",true),entry("d","withdrawn","course",false),
                entry("e","inactive","course",true),entry("f","source","other",true)
            ],
            "events":[
                mark("legacy","source",Some("a"),past,Some("late")),
                mark("initial","unchecked",Some("b"),past,Some("present")),
                mark("clear-own","unchecked",Some("b"),past,None),
                mark("saved-excuse","withdrawn",Some("d"),past,Some("excused")),
                mark("cleared-first","source",Some("a"),cleared,Some("present")),
                mark("clear-last","source",Some("a"),cleared,None),
                mark("unscoped","source",None::<&str>,cleared,Some("present")),
                mark("reversed-first","source",Some("a"),reversed,Some("absent")),
                json!({"id":"reverse-last","payload":{"kind":"reversal","targetId":"reversed-first"}}),
                mark("other","source",Some("f"),reversed,Some("present")),
                mark("future","source",Some("a"),future,Some("present"))
            ],
            "peerSessionDates":{"b":[past,peer_only,peer_only],"d":[peer_only],"hidden-entry":["2032-01-01"]}
        });
        let read = |course, date, view| {
            attendance_view(
                &snapshot,
                &json!({"courseId":course,"date":date,"view":view}),
                "https://wartaq.example",
            )
            .unwrap()
        };
        let session = read("course", past, "session");
        assert_eq!(session["sessionCounts"], json!({"marked":1,"unmarked":3}));
        let rows = session["session"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0]["status"], "present");
        assert_eq!(rows[0]["eventId"], "legacy");
        assert_eq!(rows[1]["status"], "absent");
        assert_eq!(rows[1]["savedStatus"], "unmarked");
        assert_eq!(rows[1]["eventId"], "clear-own");
        assert_eq!(rows[2]["status"], "absent");
        assert!(rows[2]["eventId"].is_null());

        let matrix = attendance_matrix(
            &snapshot,
            &json!({"courseId":"course","from":past,"through":future}),
        )
        .unwrap();
        assert_eq!(matrix["columns"], json!([past, future]));
        let rows = matrix["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(
            rows[0]["values"],
            json!([["present", "legacy"], ["present", "future"]])
        );
        assert_eq!(rows[1]["values"], json!([null, null]));
        assert_eq!(rows[2]["values"], json!([null, null]));
        assert_eq!(rows[3]["values"], json!([null, null]));

        for day in [cleared, reversed] {
            let session = read("course", day, "session");
            let rows = session["session"].as_array().unwrap();
            assert!(rows.iter().all(|row| row["status"] == "unmarked"));
        }
        let unscoped = read("none", cleared, "session");
        assert_eq!(unscoped["session"][0]["status"], "present");
        assert_eq!(unscoped["session"][1]["status"], "unmarked");

        let overview = read("course", peer_only, "overview");
        let earlier = read("course", cleared, "overview");
        assert_eq!(earlier["totals"][0]["present"], 2);
        assert_eq!(earlier["totals"][0]["presentThroughDate"], 1);
        assert_eq!(earlier["totals"][1]["presentThroughDate"], 0);
        assert_eq!(overview["totals"][0]["presentThroughDate"], 2);
        assert_eq!(overview["recentDates"], json!([past, future, peer_only]));
        assert_eq!(overview["session"][0]["status"], "unmarked");
        assert_eq!(overview["session"][1]["status"], "absent");
        assert_eq!(overview["session"][2]["status"], "unmarked");
        assert_eq!(overview["followUp"][0]["studentId"], "unchecked");
        assert_eq!(
            overview["followUp"][0]["marks"],
            json!(["absent", "absent", "absent"])
        );
        assert_eq!(overview["totals"][1]["absent"], 3);
        assert_eq!(overview["totals"][3]["absent"], 0);
        assert_eq!(overview["totals"][3]["excused"], 1);
        assert_eq!(overview["totals"][4]["absent"], 2);
        assert!(!overview.to_string().contains("hidden-entry"));
        let chart = read("course", past, "chart");
        assert_eq!(chart["chart"][0]["evidence"], "100% (2/2)");
        assert!(
            chart["chart"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["evidence"] == "0% (0/3)")
        );

        let summary = attendance_summary(&snapshot).unwrap();
        let marks = summary["attendance"].as_array().unwrap();
        let checked = marks
            .iter()
            .find(|row| row["value"]["date"] == past && row["value"]["studentId"] == "source")
            .unwrap();
        assert_eq!(checked["event"]["payload"]["status"], "late");
        assert_eq!(checked["value"]["status"], "present");
        let inferred: Vec<_> = marks.iter().filter(|row| row["event"].is_null()).collect();
        assert_eq!(inferred.len(), 7);
        assert!(
            inferred
                .iter()
                .all(|row| row["value"]["status"] == "absent")
        );
        let details = student_details(
            &snapshot,
            &json!({"studentId":"unchecked","courseId":"course"}),
        )
        .unwrap();
        assert_eq!(details["attendance"].as_array().unwrap().len(), 3);
        assert!(
            details["attendance"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["status"] == "absent" && row["eventId"].is_null())
        );
        assert_eq!(
            details["attendanceSummary"],
            json!({"present":0,"absent":3,"excused":0,"total":3,"rate":0})
        );
        let ranged = student_details(
            &snapshot,
            &json!({"studentId":"source","from":past,"through":cleared}),
        )
        .unwrap();
        let rows = ranged["attendance"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["date"], cleared);
        assert_eq!(rows[0]["eventId"], "unscoped");
        assert!(rows[0]["courseId"].is_null());
        assert!(rows[0]["courseName"].is_null());
        assert_eq!(rows[0]["inferred"], false);
        assert_eq!(rows[1]["courseId"], "course");
        assert_eq!(rows[1]["courseName"], "Course");
        assert_eq!(rows[1]["status"], "present");
        assert_eq!(rows[1]["eventId"], "legacy");
        assert_eq!(
            ranged["attendanceSummary"],
            json!({"present":2,"absent":0,"excused":0,"total":2,"rate":100})
        );
        assert_eq!(ranged["courses"][0]["attendanceSummary"]["total"], 1);
        assert_eq!(
            ranged["courses"][1]["attendanceSummary"],
            json!({"present":0,"absent":0,"excused":0,"total":0,"rate":null})
        );
        let peer = student_details(
            &snapshot,
            &json!({"studentId":"unchecked","courseId":"course","from":peer_only,"through":peer_only}),
        )
        .unwrap();
        assert_eq!(
            peer["attendance"],
            json!([{"kind":"attendance","studentId":"unchecked","enrollmentId":"b","date":peer_only,"status":"absent","eventId":null,"courseId":"course","courseName":"Course","inferred":true}])
        );
        assert_eq!(
            peer["attendanceSummary"],
            peer["courses"][0]["attendanceSummary"]
        );
        let withdrawn = student_details(&snapshot, &json!({"studentId":"withdrawn"})).unwrap();
        assert_eq!(
            withdrawn["attendanceSummary"],
            json!({"present":0,"absent":0,"excused":1,"total":1,"rate":0})
        );
        let inactive = student_details(&snapshot, &json!({"studentId":"inactive"})).unwrap();
        assert_eq!(
            inactive["attendanceSummary"],
            json!({"present":0,"absent":2,"excused":0,"total":2,"rate":0})
        );
    }

    #[test]
    fn directory_browses_available_memberships_and_limits_selected_course() {
        let course = "aa000000-0000-4000-8000-000000000001";
        let other = "aa000000-0000-4000-8000-000000000002";
        let snapshot = json!({
            "students":[
                {"studentId":"current","name":"A","group":"Roster","active":true},
                {"studentId":"inactive","name":"B","group":"Roster","active":false},
                {"studentId":"empty","name":"C","group":"","active":true}
            ],
            "courses":[{"id":course,"name":"First","open":true},{"id":other,"name":"Second","open":false}],
            "enrollments":[
                {"id":"a","courseId":course,"studentId":"current","level":"","active":true},
                {"id":"b","courseId":other,"studentId":"current","level":"Other","active":false},
                {"id":"c","courseId":course,"studentId":"inactive","level":"Inactive","active":true}
            ]
        });
        let first = json!({"courseId":course,"enrollmentId":"a","name":"First","open":true,"active":true,"level":""});
        let second = json!({"courseId":other,"enrollmentId":"b","name":"Second","open":false,"active":false,"level":"Other"});
        let browse = find_students(&snapshot, &directory_filter(&json!({})).unwrap()).unwrap();
        assert_eq!(browse["total"], 3);
        assert_eq!(browse["students"][0]["level"], "Roster");
        assert_eq!(browse["students"][0]["courses"], json!([first, second]));
        assert_eq!(browse["students"][2]["courses"], json!([]));
        let selected = find_students(
            &snapshot,
            &directory_filter(&json!({"courseId":course})).unwrap(),
        )
        .unwrap();
        assert_eq!(
            selected,
            json!({"total":2,"offset":0,"students":[{"studentId":"current","name":"A","active":true,"level":"","courses":[first]},{"studentId":"inactive","name":"B","active":true,"level":"Inactive","courses":[{"courseId":course,"enrollmentId":"c","name":"First","open":true,"active":true,"level":"Inactive"}]}]})
        );
        let legacy = find_students(
            &snapshot,
            &directory_filter(&json!({"courseId":course,"status":"inactive"})).unwrap(),
        )
        .unwrap();
        assert_eq!(legacy, selected);
        let empty = find_students(
            &snapshot,
            &directory_filter(&json!({"courseId":other})).unwrap(),
        )
        .unwrap();
        assert_eq!(empty["total"], 0);
        assert!(directory_filter(&json!({"query":null})).is_err());
    }

    #[test]
    fn staff_attendance_dates_are_optional_validated_calendar_dates() {
        let student = "aa000000-0000-4000-8000-000000000001";
        assert!(details_filter(&json!({"studentId":student})).is_ok());
        assert!(details_filter(&json!({"studentId":student,"from":"2024-02-29"})).is_ok());
        assert!(details_filter(&json!({"studentId":student,"through":"2024-02-29"})).is_ok());
        for bounds in [
            json!({"from":"2024-03-01","through":"2024-02-29"}),
            json!({"from":"2026-02-29"}),
            json!({"through":null}),
            json!({"from":"2024-02-29T00:00:00Z"}),
        ] {
            let mut args = bounds;
            args["studentId"] = json!(student);
            assert!(details_filter(&args).is_err());
        }
        assert!(attendance_filter(&json!({"courseId":"none"})).unwrap()["date"].is_null());
        assert!(attendance_filter(&json!({"courseId":"none","date":null})).is_err());
        assert!(attendance_filter(&json!({"courseId":"none","date":"2026-02-29"})).is_err());
    }

    #[test]
    fn course_list_uses_saved_marks_and_only_eligible_peer_dates() {
        let date = "2026-02-27";
        let inactive_peer_date = "2026-02-28";
        let course = |id, open| json!({"id":id,"name":id,"open":open});
        let mark = |id, student, enrollment, status: Option<&str>| json!({"id":id,"payload":{"kind":"attendance","studentId":student,"enrollmentId":enrollment,"date":date,"status":status}});
        let courses = json!([
            course("history", false),
            course("peer", true),
            course("clear", true),
            course("reversed", true)
        ]);
        let snapshot = json!({
            "courses":courses,
            "students":[{"studentId":"active","active":true},{"studentId":"inactive","active":false}],
            "enrollments":[
                {"id":"a","studentId":"inactive","courseId":"history","active":false},
                {"id":"b","studentId":"active","courseId":"peer","active":true},
                {"id":"c","studentId":"active","courseId":"clear","active":false},
                {"id":"d","studentId":"active","courseId":"reversed","active":true},
                {"id":"e","studentId":"inactive","courseId":"reversed","active":true}
            ],
            "events":[
                mark("saved","inactive",Some("a"),Some("late")),
                mark("initial","active",Some("c"),Some("present")),
                mark("cleared","active",Some("c"),None),
                mark("original","active",Some("d"),Some("absent")),
                json!({"id":"correction","payload":{"kind":"reversal","targetId":"original"}}),
                mark("unscoped","active",None::<&str>,Some("present")),
                mark("mismatch","inactive",Some("d"),Some("present"))
            ],
            "peerSessionDates":{"b":[date],"c":[date,inactive_peer_date],"e":[date,inactive_peer_date],"hidden":[date,inactive_peer_date]}
        });
        assert_eq!(list_courses(&snapshot, None).unwrap(), courses);
        let mut expected = courses;
        for day in [date, inactive_peer_date] {
            for (index, course) in expected.as_array_mut().unwrap().iter_mut().enumerate() {
                course["recordedOnDate"] = json!((day == date && index < 2) || index == 3);
            }
            assert_eq!(list_courses(&snapshot, Some(day)).unwrap(), expected);
        }
    }

    #[test]
    fn course_views_keep_blank_level_and_cleared_revision() {
        let snapshot = json!({"courses":[{"id":"course","name":"Course","open":true}],"students":[{"studentId":"student","name":"إبراهيم","active":true,"group":"Roster"}],"enrollments":[{"id":"entry","courseId":"course","studentId":"student","level":"","active":true}],"events":[
            {"id":"original","payload":{"kind":"attendance","date":"2026-11-27","studentId":"student","enrollmentId":"entry","status":"late"}},
            {"id":"cleared","payload":{"kind":"attendance","date":"2026-11-27","studentId":"student","enrollmentId":"entry","status":null}}
        ]});
        let filter =
            json!({"courseId":"course","date":"2026-11-27","view":"overview","language":"en"});
        let result = attendance_view(&snapshot, &filter, "https://wartaq.example").unwrap();
        assert_eq!(
            result["summaryUrl"],
            "https://wartaq.example/?page=app&tab=summary&course=course"
        );
        assert_eq!(result["session"][0]["status"], "unmarked");
        assert_eq!(result["session"][0]["eventId"], "cleared");
        assert_eq!(result["session"][0]["level"], "");
        assert_eq!(result["totals"][0]["present"], 0);
        let mut filter = filter;
        filter["view"] = json!("chart");
        let chart = attendance_view(&snapshot, &filter, "https://wartaq.example").unwrap();
        assert_eq!(
            chart["summaryUrl"],
            "https://wartaq.example/?page=app&tab=charts&course=course"
        );
        let query =
            json!({"courseId":"course","query":"ابرا","status":"all","offset":0,"limit":20});
        let students = find_students(&snapshot, &query).unwrap();
        assert_eq!(students["total"], 1);
        assert_eq!(students["students"][0]["level"], "");
    }
}
