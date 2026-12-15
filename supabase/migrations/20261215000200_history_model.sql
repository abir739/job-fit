-- Which Gemini model wrote each saved analysis (null for older rows).
-- Lets me compare models later, e.g. with the eval suite. Safe to run again.
alter table public.job_history add column if not exists model text;
