import { useEffect, useState } from 'react'
import type { Course } from '../shared/neon'
import { getNotebookView } from './neon'

export function InvitationCoursePicker({
  userId,
  ar,
  courseId,
  chooseCourse,
}: {
  userId: string
  ar: boolean
  courseId: string
  chooseCourse: (courseId: string) => void
}) {
  const [courses, setCourses] = useState<Course[] | 'error'>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void getNotebookView(userId, { kind: 'catalog' }, controller.signal)
      .then(({ courses }) => {
        if (!controller.signal.aborted) setCourses(courses.filter((course) => course.open))
      })
      .catch(() => {
        if (!controller.signal.aborted) setCourses('error')
      })
    return () => controller.abort()
  }, [attempt, userId])
  return (
    <>
      <label className="min-w-0">
        {ar ? 'الدورة الافتراضية' : 'Default course'}
        <select
          className="min-h-11 min-w-0 max-w-full"
          value={courseId}
          disabled={!Array.isArray(courses)}
          onChange={(event) => chooseCourse(event.target.value)}
        >
          <option value="">{ar ? 'بلا تحديد دورة' : 'No course selected'}</option>
          {Array.isArray(courses) &&
            courses.map((course) => (
              <option key={course.id} value={course.id} dir="auto">
                {course.name}
              </option>
            ))}
        </select>
      </label>
      {courses === undefined && (
        <p role="status">{ar ? 'جارٍ تحميل الدورات…' : 'Loading courses…'}</p>
      )}
      {courses === 'error' && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert">{ar ? 'تعذّر تحميل الدورات.' : 'Could not load courses.'}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setCourses(undefined)
              setAttempt((current) => current + 1)
            }}
          >
            {ar ? 'إعادة تحميل الدورات' : 'Reload courses'}
          </button>
        </div>
      )}
    </>
  )
}
