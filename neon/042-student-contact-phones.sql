ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS personal_phone text,
  ADD COLUMN IF NOT EXISTS father_phone text,
  ADD COLUMN IF NOT EXISTS mother_phone text,
  ADD COLUMN IF NOT EXISTS other_phone text,
  ADD COLUMN IF NOT EXISTS other_phone_label text;
