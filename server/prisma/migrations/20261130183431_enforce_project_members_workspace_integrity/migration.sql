-- Enforce, at the database level, that every project_members row
--   (1) references a project that belongs to the stated workspace, and
--   (2) references a user who is currently a member of that same workspace.
-- Deleting a project or removing a workspace member cascades to project_members.

-- AlterTable: add workspace_id as nullable first so existing rows can be backfilled safely
ALTER TABLE "project_members" ADD COLUMN "workspace_id" UUID;

-- Backfill workspace_id from the associated project
UPDATE "project_members" pm
SET "workspace_id" = p."workspace_id"
FROM "projects" p
WHERE p."id" = pm."project_id";

-- Preflight validation: fail cleanly instead of silently deleting invalid project_members rows.
-- Detects rows whose user is not a member of the project's workspace (and any unexpected NULL workspace_id).
DO $$
DECLARE
  v_orphan_count INTEGER;
  v_invalid_member_count INTEGER;
BEGIN
  SELECT count(*)::int
  INTO v_orphan_count
  FROM "project_members" pm
  WHERE pm."workspace_id" IS NULL;

  IF v_orphan_count > 0 THEN
    RAISE EXCEPTION
      'Migration aborted: found % project_members row(s) with no matching project for workspace_id backfill. Resolve those rows explicitly before re-running this migration.',
      v_orphan_count;
  END IF;

  SELECT count(*)::int
  INTO v_invalid_member_count
  FROM "project_members" pm
  WHERE NOT EXISTS (
    SELECT 1
    FROM "workspace_members" wm
    WHERE wm."workspace_id" = pm."workspace_id"
      AND wm."user_id" = pm."user_id"
  );

  IF v_invalid_member_count > 0 THEN
    RAISE EXCEPTION
      'Migration aborted: found % invalid project_members row(s) whose user is not a member of the project''s workspace. Resolve those rows explicitly before re-running this migration.',
      v_invalid_member_count;
  END IF;
END $$;

-- Every remaining row now has a workspace_id
ALTER TABLE "project_members" ALTER COLUMN "workspace_id" SET NOT NULL;

-- DropForeignKey: replaced by the composite (project_id, workspace_id) foreign key below
ALTER TABLE "project_members" DROP CONSTRAINT "project_members_project_id_fkey";

-- CreateIndex: PostgreSQL requires a unique key on the referenced columns of a composite foreign key
CREATE UNIQUE INDEX "uq_projects_id_workspace_id" ON "projects"("id", "workspace_id");

-- CreateIndex: supports the cascade from workspace_members deletes
CREATE INDEX "idx_project_members_workspace_id_user_id" ON "project_members"("workspace_id", "user_id");

-- AddForeignKey: the project must belong to the stated workspace
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_workspace_id_fkey" FOREIGN KEY ("project_id", "workspace_id") REFERENCES "projects"("id", "workspace_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey: the user must be a member of the stated workspace
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_members"("workspace_id", "user_id") ON DELETE CASCADE ON UPDATE NO ACTION;
