-- Drawings, notes and template placement a grader adds on top of a frame's
-- photo (src/lib/designQualityMarkup.ts). The photo itself stays in the PF app.
alter table design_quality_pieces add column if not exists markup jsonb;
