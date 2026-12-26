use super::*;

#[tokio::test]
async fn outreach_permission_claim_and_suppression() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let api = crate::api::create(
        &url,
        "http://127.0.0.1:3100",
        "synthetic-outreach-test-secret-for-local-db".into(),
        None,
    )
    .unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let ids: Vec<String> = tx
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,16))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let teacher = &ids[0];
    let student = &ids[1];
    let course = &ids[2];
    tx.execute(
        "INSERT INTO teachers(id,name,auth_user_id,access_mode) VALUES($1::text::uuid,'Synthetic teacher',$1,'read_write')",
        &[teacher],
    )
    .await
    .unwrap();
    let group = &ids[4];
    tx.execute(
        "INSERT INTO teachers(id,name,auth_user_id,access_mode) VALUES($1::text::uuid,'Course teacher',$1,'read_write')",
        &[group],
    )
    .await
    .unwrap();
    tx.execute("INSERT INTO students(id,name,teacher_id,mother_phone,group_name,active) VALUES($1::text::uuid,'Test',$2::text::uuid,'٠٩٩٩١٢٣٤٥٦','Roster level',false)",&[student,teacher]).await.unwrap();
    tx.execute(
        "INSERT INTO courses(id,name,open) VALUES($1::text::uuid,'Test',true)",
        &[course],
    )
    .await
    .unwrap();
    tx.execute("INSERT INTO course_enrollments(id,course_id,student_id,teacher_id) VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,$3::text::uuid)",&[course,student,group]).await.unwrap();
    let admin = Scope {
        subject: &ids[3],
        course,
        admin: true,
        teacher,
    };
    let staff = Scope {
        subject: teacher,
        course,
        admin: false,
        teacher,
    };
    let other = Scope {
        subject: &ids[4],
        course,
        admin: false,
        teacher: &ids[4],
    };
    assert_eq!(other.list(&tx, "").await.unwrap()["people"], json!([]));
    let mut cmd = Command {
        action: "verify".into(),
        id: ids[5].clone(),
        topic: "permission".into(),
        student: student.clone(),
        field: "mother".into(),
        phone: "+963999123456".into(),
        source: "phone".into(),
        language: "ar".into(),
        purposes: vec![
            "general".into(),
            "absence".into(),
            "invite".into(),
            "announcement".into(),
        ],
        ..Default::default()
    };
    assert!(matches!(
        staff.apply(&tx, &cmd, b"a").await,
        Err(Problem::Forbidden)
    ));
    admin.apply(&tx, &cmd, b"a").await.unwrap();
    let list = staff.list(&tx, "").await.unwrap();
    assert_eq!(list["people"][0]["roster"], "");
    assert_eq!(list["people"][0]["groupId"], *group);
    assert_eq!(list["people"][0]["groupName"], "Course teacher");
    cmd.revision = list["people"][0]["contacts"][0]["revision"]
        .as_str()
        .unwrap()
        .into();
    cmd.action = "handoff".into();
    cmd.topic = "invite".into();
    cmd.id = ids[15].clone();
    cmd.group = "linked-group".into();
    cmd.generation = 4;
    let snapshot = json!({"groups":[
        {"id":"community","phones":[],"hidden":0,"code":"synthetic-parent"},
        {"id":"linked-group","phones":[],"hidden":0,"code":"synthetic-code"}
    ]});
    tx.execute(
        "UPDATE whatsapp_bridge SET course_id=$1::text::uuid,generation=4,
          phase='ready',refreshed_at=now(),snapshot=$2,
          mapping=jsonb_build_object('linked-group',$3::text,'community',$4::text)
         WHERE singleton",
        &[course, &snapshot, group, teacher],
    )
    .await
    .unwrap();
    assert!(matches!(
        staff.apply(&tx, &cmd, b"invite").await,
        Err(Problem::Forbidden)
    ));
    // An explicit mapping still restricts invitations for the first group in the snapshot.
    cmd.group = "community".into();
    assert!(matches!(
        admin.apply(&tx, &cmd, b"parent").await,
        Err(Problem::Conflict)
    ));
    cmd.group = "linked-group".into();
    assert_eq!(
        admin.apply(&tx, &cmd, b"invite").await.unwrap()["link"],
        "https://chat.whatsapp.com/synthetic-code"
    );
    assert_eq!(
        admin.apply(&tx, &cmd, b"invite").await.unwrap(),
        json!({"replayed":true})
    );
    cmd.action = "handoff".into();
    cmd.topic = "2026-10-10".into();
    cmd.id = ids[6].clone();
    assert!(matches!(
        staff.apply(&tx, &cmd, b"b").await,
        Err(Problem::Conflict)
    ));
    let enrollment:String=tx.query_one("SELECT id::text FROM course_enrollments WHERE student_id=$1::text::uuid AND course_id=$2::text::uuid",&[student,course]).await.unwrap().get(0);
    let mark = json!({"kind":"attendance","studentId":student,"enrollmentId":enrollment,"status":"absent","date":"2026-10-10"});
    tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload,enrollment_id) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,'Test',now(),$4,$5::text::uuid)",&[&ids[10],teacher,student,&mark,&enrollment]).await.unwrap();
    assert_eq!(
        staff.list(&tx, &cmd.topic).await.unwrap()["absent"],
        json!([student])
    );
    let mut clear = mark.clone();
    clear["status"] = Value::Null;
    tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload,enrollment_id) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,'Test',now()-interval '1 day',$4,$5::text::uuid)",&[&ids[11],teacher,student,&clear,&enrollment]).await.unwrap();
    assert_eq!(
        staff.list(&tx, &cmd.topic).await.unwrap()["absent"],
        json!([])
    );
    let undo_clear = json!({"kind":"reversal","targetId":ids[11],"reason":"Test"});
    tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload) VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,'Test',now(),$3)",&[teacher,student,&undo_clear]).await.unwrap();
    assert_eq!(
        staff.list(&tx, &cmd.topic).await.unwrap()["absent"],
        json!([student])
    );
    let undo = json!({"kind":"reversal","studentId":student,"targetId":ids[10],"reason":"Test"});
    tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload) VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,'Test',now(),$3)",&[teacher,student,&undo]).await.unwrap();
    assert_eq!(
        staff.list(&tx, &cmd.topic).await.unwrap()["absent"],
        json!([])
    );
    assert!(matches!(
        staff.apply(&tx, &cmd, b"b").await,
        Err(Problem::Conflict)
    ));
    cmd.topic = "general".into();
    staff.apply(&tx, &cmd, b"b").await.unwrap();
    assert_eq!(
        staff.apply(&tx, &cmd, b"b").await.unwrap()["replayed"],
        true
    );
    cmd.id = ids[7].clone();
    assert!(matches!(
        admin.apply(&tx, &cmd, b"c").await,
        Err(Problem::Conflict)
    ));
    cmd.previous = ids[6].clone();
    cmd.action = "sent".into();
    staff.apply(&tx, &cmd, b"c").await.unwrap();
    cmd.id = ids[12].clone();
    cmd.previous = ids[7].clone();
    cmd.action = "claim".into();
    staff.apply(&tx, &cmd, b"claim").await.unwrap();
    cmd.id = ids[13].clone();
    cmd.previous = ids[12].clone();
    cmd.action = "later".into();
    staff.apply(&tx, &cmd, b"later").await.unwrap();
    cmd.id = ids[8].clone();
    cmd.action = "stop".into();
    cmd.topic = "permission".into();
    staff.apply(&tx, &cmd, b"d").await.unwrap();
    let list = staff.list(&tx, "").await.unwrap();
    assert_eq!(list["people"][0]["contacts"][0]["blocked"], true);
    assert_eq!(list["activity"][1]["action"], "later");
    assert!(list["activity"][1]["due"].is_string());
    assert_eq!(list["activity"][3]["action"], "sent");
    cmd.id = ids[9].clone();
    cmd.previous = ids[13].clone();
    cmd.topic = "general".into();
    cmd.action = "handoff".into();
    assert!(matches!(
        staff.apply(&tx, &cmd, b"e").await,
        Err(Problem::Conflict | Problem::Forbidden)
    ));

    cmd.action = "verify".into();
    cmd.id = ids[14].clone();
    cmd.previous = "renew".into();
    cmd.topic = "permission".into();
    cmd.revision.clear();
    admin.apply(&tx, &cmd, b"renew").await.unwrap();
    for phone in ["+12025550123", "+963999123456"] {
        tx.execute(
            "UPDATE students SET mother_phone=$2 WHERE id=$1::text::uuid",
            &[student, &phone],
        )
        .await
        .unwrap();
    }
    let list = staff.list(&tx, "").await.unwrap();
    assert_eq!(list["people"][0]["contacts"][0]["revision"], "");
    assert_eq!(list["people"][0]["contacts"][0]["purposes"], json!([]));
}
