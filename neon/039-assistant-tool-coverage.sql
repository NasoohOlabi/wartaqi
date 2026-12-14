-- Keep both the previous and current agent versions valid through a rolling deployment.
ALTER TABLE public.assistant_quality_events
  DROP CONSTRAINT IF EXISTS assistant_quality_events_tools_check,
  ADD CONSTRAINT assistant_quality_events_tools_check
  CHECK (cardinality(tools) <= 16 AND tools <@ ARRAY[
    'get_account', 'get_profile', 'get_my_attendance', 'list_courses', 'find_students',
    'get_student_details', 'get_course_attendance_view', 'get_course_workflow',
    'get_notebook', 'get_attendance_summary', 'get_admin_board',
    'get_notebook_history', 'export_course_report', 'update_profile', 'update_student',
    'sync_attendance', 'sync_student', 'append_events', 'save_student',
    'create_student_in_course', 'save_course', 'set_course_status', 'set_course_thresholds',
    'save_enrollment', 'save_grades', 'save_grade_decision', 'set_handbook_received'
  ]);
