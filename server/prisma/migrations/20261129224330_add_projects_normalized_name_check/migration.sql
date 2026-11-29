-- AddCheckConstraint
ALTER TABLE "projects"
ADD CONSTRAINT "chk_projects_normalized_name_matches_name"
CHECK (
  "name" = btrim("name", E' \t\n\r')
  AND "normalized_name" = lower("name")
);
