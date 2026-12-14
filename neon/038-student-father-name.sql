ALTER TABLE public.students ADD COLUMN IF NOT EXISTS father_name text;

CREATE OR REPLACE FUNCTION public.wartaq_normalize_student_name(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(btrim(regexp_replace(value COLLATE "C",
    U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g'))
    COLLATE "und-x-icu")
$$;

CREATE OR REPLACE FUNCTION public.wartaq_student_name_key(display_name text, given_name text, family_name text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(
    NULLIF(public.wartaq_normalize_student_name(given_name), '') || ' ' || NULLIF(public.wartaq_normalize_student_name(family_name), ''),
    public.wartaq_normalize_student_name(display_name))
$$;

CREATE INDEX IF NOT EXISTS students_name_key_idx
  ON public.students (public.wartaq_student_name_key(name, first_name, last_name));

-- Call after the tentative creation transaction has acquired its advisory lock.
CREATE OR REPLACE FUNCTION public.wartaq_student_identity_conflict(
  display_name text, given_name text, family_name text, father text, year integer
)
RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
  WITH matches AS (
    SELECT public.wartaq_normalize_student_name(s.father_name) = public.wartaq_normalize_student_name(father) AS same_father,
           s.birth_year = year AS same_year
    FROM public.students s
    WHERE public.wartaq_student_name_key(s.name, s.first_name, s.last_name)
        = public.wartaq_student_name_key(display_name, given_name, family_name)
      AND (
        NULLIF(public.wartaq_normalize_student_name(given_name), '') IS NULL
        OR NULLIF(public.wartaq_normalize_student_name(family_name), '') IS NULL
        OR NULLIF(public.wartaq_normalize_student_name(s.first_name), '') IS NULL
        OR NULLIF(public.wartaq_normalize_student_name(s.last_name), '') IS NULL
        OR (public.wartaq_normalize_student_name(s.first_name) = public.wartaq_normalize_student_name(given_name)
          AND public.wartaq_normalize_student_name(s.last_name) = public.wartaq_normalize_student_name(family_name))
      )
  )
  SELECT CASE
    WHEN count(*) > 0 AND NULLIF(public.wartaq_normalize_student_name(father), '') IS NULL THEN 'student_father_name_required'
    WHEN bool_or(same_father) AND year IS NULL THEN 'student_birth_year_required'
    WHEN bool_or(same_father AND same_year) THEN 'student_duplicate'
  END
  FROM matches
$$;
