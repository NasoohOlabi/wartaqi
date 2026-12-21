param(
    [ValidatePattern('^wartaqi-prod-copy-db(?:-[a-z0-9-]+)?$')][string]$Container = 'wartaqi-prod-copy-db'
)

$ErrorActionPreference = 'Stop'
$info = docker inspect --type container $Container | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$info.State.Running -or $info.HostConfig.NetworkMode -eq 'host') {
    throw 'Expected a running private local clone container.'
}
if ($info.NetworkSettings.Ports.PSObject.Properties | Where-Object Value) {
    throw 'The clone database must have no published ports.'
}

$sql = @'
BEGIN READ ONLY;
WITH event_counts AS (
    SELECT student_id, count(*) AS events FROM events GROUP BY student_id
), course_sizes AS (
    SELECT courses.id, count(course_enrollments.id) AS students
    FROM courses LEFT JOIN course_enrollments ON course_enrollments.course_id = courses.id AND course_enrollments.active
    GROUP BY courses.id
)
SELECT jsonb_pretty(jsonb_build_object(
    'students', (SELECT count(*) FROM students),
    'assignedStudents', (SELECT count(*) FROM students WHERE teacher_id IS NOT NULL),
    'teachers', (SELECT count(*) FROM teachers),
    'courses', (SELECT count(*) FROM courses),
    'openCourses', (SELECT count(*) FROM courses WHERE open),
    'enrollments', (SELECT count(*) FROM course_enrollments),
    'activeEnrollments', (SELECT count(*) FROM course_enrollments WHERE active),
    'events', (SELECT count(*) FROM events),
    'eventsByKind', (SELECT jsonb_object_agg(kind, total) FROM (
        SELECT payload->>'kind' AS kind, count(*) AS total FROM events GROUP BY 1
    ) AS kinds WHERE kind IN ('attendance', 'note', 'reversal', 'student')),
    'activeAccountsByRole', (SELECT jsonb_object_agg(role, total) FROM (
        SELECT role, count(*) AS total FROM app_accounts WHERE active GROUP BY role
    ) AS roles),
    'eventsPerStudentP95', (SELECT percentile_disc(0.95) WITHIN GROUP (ORDER BY coalesce(event_counts.events, 0))
        FROM students LEFT JOIN event_counts ON event_counts.student_id = students.id),
    'enrolledStudentsPerCourseP95', (SELECT percentile_disc(0.95) WITHIN GROUP (ORDER BY students) FROM course_sizes)
));
COMMIT;
'@
$result = $sql | docker exec -i $Container psql -X -qAt -U postgres -d notebook_prod_copy -v ON_ERROR_STOP=1
if ($LASTEXITCODE -ne 0) { throw 'Could not profile the local clone.' }
$result
