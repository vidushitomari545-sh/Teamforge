import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { describe, it, expect, afterEach, afterAll } from 'vitest';
import { prisma } from '../src/config/prisma.js';

const normalizeProjectName = (name) => name.trim().toLowerCase();

describe('Projects Database Model & Composite Unique Constraint', () => {
  const createdWorkspaceIds = [];
  const createdUserIds = [];

  const createTestUser = async (label = 'user') => {
    const user = await prisma.users.create({
      data: {
        full_name: `Test ${label}`,
        email: `proj-model-${label}-${crypto.randomUUID()}@example.com`,
        password_hash: '$2b$12$testHashNotUsedForAuth12345678901234567890123456',
      },
    });
    createdUserIds.push(user.id);
    return user;
  };

  const createTestWorkspace = async (ownerId, name = 'Test Workspace') => {
    const workspace = await prisma.$transaction(async (tx) => {
      const ws = await tx.workspaces.create({
        data: {
          name,
          created_by: ownerId,
        },
      });

      await tx.workspace_members.create({
        data: {
          workspace_id: ws.id,
          user_id: ownerId,
          role: 'owner',
        },
      });

      return ws;
    });

    createdWorkspaceIds.push(workspace.id);
    return workspace;
  };

  const addTestWorkspaceMember = async (workspaceId, userId, role = 'member') =>
    prisma.workspace_members.create({
      data: { workspace_id: workspaceId, user_id: userId, role },
    });

  afterEach(async () => {
    if (createdWorkspaceIds.length > 0) {
      await prisma.projects.deleteMany({
        where: { workspace_id: { in: createdWorkspaceIds } },
      });
      await prisma.workspaces.deleteMany({
        where: { id: { in: createdWorkspaceIds } },
      });
      createdWorkspaceIds.length = 0;
    }

    if (createdUserIds.length > 0) {
      await prisma.users.deleteMany({
        where: { id: { in: createdUserIds } },
      });
      createdUserIds.length = 0;
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('Prisma Schema & Client Contract', () => {
    it('exposes the projects and project_members models, scalar fields, and relations in Prisma Client', () => {
      expect(Prisma.ModelName.projects).toBe('projects');
      expect(Prisma.ModelName.project_members).toBe('project_members');
      expect(prisma.projects).toBeDefined();
      expect(prisma.project_members).toBeDefined();

      expect(Prisma.ProjectsScalarFieldEnum).toEqual({
        id: 'id',
        workspace_id: 'workspace_id',
        name: 'name',
        normalized_name: 'normalized_name',
        description: 'description',
        status: 'status',
        access_mode: 'access_mode',
        created_by: 'created_by',
        created_at: 'created_at',
        updated_at: 'updated_at',
      });

      expect(Prisma.Project_membersScalarFieldEnum).toEqual({
        project_id: 'project_id',
        workspace_id: 'workspace_id',
        user_id: 'user_id',
        added_at: 'added_at',
      });

      const projectsModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'projects');
      const projectMembersModel = Prisma.dmmf.datamodel.models.find(
        (m) => m.name === 'project_members'
      );
      const workspacesModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'workspaces');
      const usersModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'users');

      expect(projectsModel).toBeDefined();
      expect(projectMembersModel).toBeDefined();
      expect(projectsModel.fields.map((f) => f.name)).toEqual(
        expect.arrayContaining([
          'id',
          'workspace_id',
          'name',
          'normalized_name',
          'description',
          'status',
          'access_mode',
          'created_by',
          'created_at',
          'updated_at',
          'workspaces',
          'users',
          'project_members',
        ])
      );
      expect(projectMembersModel.fields.map((f) => f.name)).toEqual(
        expect.arrayContaining([
          'project_id',
          'workspace_id',
          'user_id',
          'added_at',
          'projects',
          'workspace_members',
          'users',
        ])
      );
      expect(workspacesModel.fields.some((f) => f.name === 'projects')).toBe(true);
      expect(usersModel.fields.some((f) => f.name === 'projects')).toBe(true);
      expect(usersModel.fields.some((f) => f.name === 'project_members')).toBe(true);
    });
  });

  describe('Defaults, Casing Preservation, and Relationships', () => {
    it('persists a project with UUID id, default active status, timestamps, and preserved display name', async () => {
      const owner = await createTestUser('owner');
      const workspace = await createTestWorkspace(owner.id, 'Alpha Team');

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Mobile App',
          normalized_name: normalizeProjectName('Mobile App'),
          created_by: owner.id,
        },
      });

      expect(project.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
      expect(project.workspace_id).toBe(workspace.id);
      expect(project.name).toBe('Mobile App');
      expect(project.normalized_name).toBe('mobile app');
      expect(project.description).toBeNull();
      expect(project.status).toBe('active');
      expect(project.access_mode).toBe('all_members');
      expect(project.created_by).toBe(owner.id);
      expect(project.created_at).toBeInstanceOf(Date);
      expect(project.updated_at).toBeInstanceOf(Date);
    });

    it('resolves workspace and creator relations in both directions', async () => {
      const owner = await createTestUser('rel-owner');
      const workspace = await createTestWorkspace(owner.id, 'Core Engineering');

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'API Gateway',
          normalized_name: normalizeProjectName('API Gateway'),
          description: 'Internal routing service',
          created_by: owner.id,
        },
        include: {
          workspaces: true,
          users: true,
        },
      });

      expect(project.workspaces.id).toBe(workspace.id);
      expect(project.workspaces.name).toBe('Core Engineering');
      expect(project.users.id).toBe(owner.id);
      expect(project.users.email).toBe(owner.email);

      const workspaceWithProjects = await prisma.workspaces.findUnique({
        where: { id: workspace.id },
        include: { projects: true },
      });
      expect(workspaceWithProjects.projects).toHaveLength(1);
      expect(workspaceWithProjects.projects[0].id).toBe(project.id);

      const userWithProjects = await prisma.users.findUnique({
        where: { id: owner.id },
        include: { projects: true },
      });
      expect(userWithProjects.projects).toHaveLength(1);
      expect(userWithProjects.projects[0].id).toBe(project.id);
    });

    it('updates status cleanly and refreshes updated_at automatically', async () => {
      const owner = await createTestUser('archive-owner');
      const workspace = await createTestWorkspace(owner.id);

      const created = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Billing Portal',
          normalized_name: normalizeProjectName('Billing Portal'),
          created_by: owner.id,
        },
      });

      await new Promise((resolve) => setTimeout(resolve, 15));

      const archived = await prisma.projects.update({
        where: { id: created.id },
        data: { status: 'archived' },
      });

      expect(archived.status).toBe('archived');
      expect(archived.updated_at.getTime()).toBeGreaterThan(created.updated_at.getTime());
    });
  });

  describe('Foreign Key Referential Integrity', () => {
    it('rejects project creation referencing a nonexistent workspace or user with P2003', async () => {
      const owner = await createTestUser('fk-owner');
      const workspace = await createTestWorkspace(owner.id);
      const nonexistentUuid = crypto.randomUUID();

      await expect(
        prisma.projects.create({
          data: {
            workspace_id: nonexistentUuid,
            name: 'Orphan Workspace Project',
            normalized_name: 'orphan workspace project',
            created_by: owner.id,
          },
        })
      ).rejects.toMatchObject({ code: 'P2003' });

      await expect(
        prisma.projects.create({
          data: {
            workspace_id: workspace.id,
            name: 'Orphan Creator Project',
            normalized_name: 'orphan creator project',
            created_by: nonexistentUuid,
          },
        })
      ).rejects.toMatchObject({ code: 'P2003' });
    });

    it('keeps projects intact if creator leaves workspace, restricts deleting referenced user, and cascades on workspace delete', async () => {
      const owner = await createTestUser('cascade-owner');
      const creatorMember = await createTestUser('creator-member');
      const workspace = await createTestWorkspace(owner.id);

      await prisma.workspace_members.create({
        data: {
          workspace_id: workspace.id,
          user_id: creatorMember.id,
          role: 'admin',
        },
      });

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Search Indexer',
          normalized_name: normalizeProjectName('Search Indexer'),
          created_by: creatorMember.id,
        },
      });

      // Leaving workspace removes workspace_members row only; project remains valid
      await prisma.workspace_members.delete({
        where: {
          workspace_id_user_id: {
            workspace_id: workspace.id,
            user_id: creatorMember.id,
          },
        },
      });

      const remainingProject = await prisma.projects.findUnique({
        where: { id: project.id },
      });
      expect(remainingProject).not.toBeNull();
      expect(remainingProject.created_by).toBe(creatorMember.id);

      // Deleting the creator user while a project still references them fails (ON DELETE RESTRICT)
      await expect(
        prisma.users.delete({
          where: { id: creatorMember.id },
        })
      ).rejects.toMatchObject({ code: 'P2003' });

      // Deleting the workspace cascades cleanly to its projects (ON DELETE CASCADE)
      await prisma.workspaces.delete({
        where: { id: workspace.id },
      });

      const deletedProject = await prisma.projects.findUnique({
        where: { id: project.id },
      });
      expect(deletedProject).toBeNull();
    });
  });

  describe('Database-Level Case-Insensitive Per-Workspace Uniqueness', () => {
    it('enforces uniqueness via (workspace_id, normalized_name) and rejects duplicates with P2002', async () => {
      const owner = await createTestUser('uniq-owner');
      const workspace = await createTestWorkspace(owner.id);

      const firstProject = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Apollo',
          normalized_name: normalizeProjectName('Apollo'),
          created_by: owner.id,
        },
      });

      // Exact or case-variant duplicate inside same workspace hits PostgreSQL unique index
      await expect(
        prisma.projects.create({
          data: {
            workspace_id: workspace.id,
            name: 'apollo',
            normalized_name: normalizeProjectName('  APOLLO  '),
            created_by: owner.id,
          },
        })
      ).rejects.toMatchObject({ code: 'P2002' });

      // Compound unique lookup key is generated cleanly by Prisma
      const foundViaUniqueKey = await prisma.projects.findUnique({
        where: {
          workspace_id_normalized_name: {
            workspace_id: workspace.id,
            normalized_name: 'apollo',
          },
        },
      });
      expect(foundViaUniqueKey?.id).toBe(firstProject.id);
    });

    it('allows identical project names across different workspaces', async () => {
      const owner = await createTestUser('multiws-owner');
      const workspaceA = await createTestWorkspace(owner.id, 'Workspace A');
      const workspaceB = await createTestWorkspace(owner.id, 'Workspace B');

      const projectA = await prisma.projects.create({
        data: {
          workspace_id: workspaceA.id,
          name: 'Design System',
          normalized_name: normalizeProjectName('Design System'),
          created_by: owner.id,
        },
      });

      const projectB = await prisma.projects.create({
        data: {
          workspace_id: workspaceB.id,
          name: 'design system',
          normalized_name: normalizeProjectName('design system'),
          created_by: owner.id,
        },
      });

      expect(projectA.id).not.toBe(projectB.id);
      expect(projectA.workspace_id).toBe(workspaceA.id);
      expect(projectB.workspace_id).toBe(workspaceB.id);
      expect(projectA.name).toBe('Design System');
      expect(projectB.name).toBe('design system');
    });

    it('keeps archived project names reserved until deleted, then allows reuse', async () => {
      const owner = await createTestUser('reuse-owner');
      const workspace = await createTestWorkspace(owner.id);

      const archivedProject = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Legacy CRM',
          normalized_name: normalizeProjectName('Legacy CRM'),
          status: 'archived',
          created_by: owner.id,
        },
      });

      await expect(
        prisma.projects.create({
          data: {
            workspace_id: workspace.id,
            name: 'legacy crm',
            normalized_name: normalizeProjectName('legacy crm'),
            created_by: owner.id,
          },
        })
      ).rejects.toMatchObject({ code: 'P2002' });

      await prisma.projects.delete({
        where: { id: archivedProject.id },
      });

      const recreated = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'LEGACY CRM',
          normalized_name: normalizeProjectName('LEGACY CRM'),
          created_by: owner.id,
        },
      });

      expect(recreated.id).not.toBe(archivedProject.id);
      expect(recreated.name).toBe('LEGACY CRM');
    });
  });

  describe('PostgreSQL CHECK Constraint (chk_projects_normalized_name_matches_name)', () => {
    it('allows valid trimmed project names with internal spaces when normalized_name matches lower(name)', async () => {
      const owner = await createTestUser('check-valid-owner');
      const workspace = await createTestWorkspace(owner.id);

      const created = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Mobile App V1',
          normalized_name: 'mobile app v1',
          created_by: owner.id,
        },
      });

      const renamed = await prisma.projects.update({
        where: { id: created.id },
        data: {
          name: 'Mobile App V2',
          normalized_name: 'mobile app v2',
        },
      });

      expect(renamed.name).toBe('Mobile App V2');
      expect(renamed.normalized_name).toBe('mobile app v2');
    });

    it('rejects inconsistent normalized_name values on insert and stale renames on update', async () => {
      const owner = await createTestUser('check-mismatch-owner');
      const workspace = await createTestWorkspace(owner.id);

      // Mixed-case normalized_name violates lower(name)
      await expect(
        prisma.projects.create({
          data: {
            workspace_id: workspace.id,
            name: 'Apollo',
            normalized_name: 'Apollo',
            created_by: owner.id,
          },
        })
      ).rejects.toMatchObject({
        code: 'P2039',
        message: expect.stringContaining('chk_projects_normalized_name_matches_name'),
      });

      // Completely mismatched normalized_name violates lower(name)
      await expect(
        prisma.projects.create({
          data: {
            workspace_id: workspace.id,
            name: 'Apollo',
            normalized_name: 'something else',
            created_by: owner.id,
          },
        })
      ).rejects.toMatchObject({
        code: 'P2039',
        message: expect.stringContaining('chk_projects_normalized_name_matches_name'),
      });

      const validProject = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Apollo',
          normalized_name: 'apollo',
          created_by: owner.id,
        },
      });

      // Updating name without updating normalized_name is rejected by PostgreSQL
      await expect(
        prisma.projects.update({
          where: { id: validProject.id },
          data: { name: 'Apollo Updated' },
        })
      ).rejects.toMatchObject({
        code: 'P2039',
        message: expect.stringContaining('chk_projects_normalized_name_matches_name'),
      });
    });

    it('rejects untrimmed project names containing leading or trailing spaces, tabs, newlines, or carriage returns', async () => {
      const owner = await createTestUser('check-trim-owner');
      const workspace = await createTestWorkspace(owner.id);

      const untrimmedCases = [
        { name: '  Apollo', normalized: 'apollo' },
        { name: 'Apollo  ', normalized: '  apollo  ' },
        { name: '\tApollo', normalized: '\tapollo' },
        { name: 'Apollo\t', normalized: 'apollo' },
        { name: '\nApollo', normalized: '\napollo' },
        { name: 'Apollo\n', normalized: 'apollo' },
        { name: '\rApollo', normalized: '\rapollo' },
        { name: 'Apollo\r\n', normalized: 'apollo\r\n' },
      ];

      for (const { name, normalized } of untrimmedCases) {
        await expect(
          prisma.projects.create({
            data: {
              workspace_id: workspace.id,
              name,
              normalized_name: normalized,
              created_by: owner.id,
            },
          })
        ).rejects.toMatchObject({
          code: 'P2039',
          message: expect.stringContaining('chk_projects_normalized_name_matches_name'),
        });
      }
    });
  });

  describe('Project Access Mode, CHECK Constraint, and project_members Table', () => {
    it('allows switching access_mode between all_members and selected_members and enforces chk_projects_access_mode', async () => {
      const owner = await createTestUser('access-mode-owner');
      const workspace = await createTestWorkspace(owner.id);

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Roadmap Q4',
          normalized_name: normalizeProjectName('Roadmap Q4'),
          created_by: owner.id,
        },
      });
      expect(project.access_mode).toBe('all_members');

      const restricted = await prisma.projects.update({
        where: { id: project.id },
        data: { access_mode: 'selected_members' },
      });
      expect(restricted.access_mode).toBe('selected_members');

      // Invalid access_mode values are rejected by chk_projects_access_mode (SQLSTATE 23514 / P2039)
      for (const invalidMode of ['private', 'public', 'ALL_MEMBERS', '']) {
        const validProjectName = `Invalid Mode ${crypto.randomUUID().slice(0, 8)}`;
        await expect(
          prisma.projects.create({
            data: {
              workspace_id: workspace.id,
              name: validProjectName,
              normalized_name: normalizeProjectName(validProjectName),
              access_mode: invalidMode,
              created_by: owner.id,
            },
          })
        ).rejects.toMatchObject({
          code: 'P2039',
          message: expect.stringContaining('chk_projects_access_mode'),
        });

        await expect(
          prisma.projects.update({
            where: { id: project.id },
            data: { access_mode: invalidMode },
          })
        ).rejects.toMatchObject({
          code: 'P2039',
          message: expect.stringContaining('chk_projects_access_mode'),
        });
      }
    });

    it('creates project_members rows, enforces composite PK uniqueness (P2002), and resolves relations', async () => {
      const owner = await createTestUser('pm-owner');
      const selectedMember = await createTestUser('pm-member');
      const workspace = await createTestWorkspace(owner.id);

      await prisma.workspace_members.create({
        data: {
          workspace_id: workspace.id,
          user_id: selectedMember.id,
          role: 'member',
        },
      });

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Restricted Initiative',
          normalized_name: normalizeProjectName('Restricted Initiative'),
          access_mode: 'selected_members',
          created_by: owner.id,
        },
      });

      const projectMembership = await prisma.project_members.create({
        data: {
          project_id: project.id,
          workspace_id: workspace.id,
          user_id: selectedMember.id,
        },
        include: {
          projects: true,
          workspace_members: true,
          users: true,
        },
      });

      expect(projectMembership.project_id).toBe(project.id);
      expect(projectMembership.workspace_id).toBe(workspace.id);
      expect(projectMembership.user_id).toBe(selectedMember.id);
      expect(projectMembership.added_at).toBeInstanceOf(Date);
      expect(projectMembership.projects.id).toBe(project.id);
      expect(projectMembership.workspace_members.role).toBe('member');
      expect(projectMembership.users.id).toBe(selectedMember.id);

      const foundByCompoundPk = await prisma.project_members.findUnique({
        where: {
          project_id_user_id: {
            project_id: project.id,
            user_id: selectedMember.id,
          },
        },
      });
      expect(foundByCompoundPk?.user_id).toBe(selectedMember.id);

      // Duplicate (project_id, user_id) is rejected by PostgreSQL primary key
      await expect(
        prisma.project_members.create({
          data: {
            project_id: project.id,
            workspace_id: workspace.id,
            user_id: selectedMember.id,
          },
        })
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('enforces project_members FK integrity (P2003) and cascades on user or project delete', async () => {
      const owner = await createTestUser('pm-fk-owner');
      const memberA = await createTestUser('pm-fk-member-a');
      const memberB = await createTestUser('pm-fk-member-b');
      const workspace = await createTestWorkspace(owner.id);
      await addTestWorkspaceMember(workspace.id, memberA.id);
      await addTestWorkspaceMember(workspace.id, memberB.id);

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Security Audit',
          normalized_name: normalizeProjectName('Security Audit'),
          access_mode: 'selected_members',
          created_by: owner.id,
        },
      });

      const nonexistentUuid = crypto.randomUUID();

      await expect(
        prisma.project_members.create({
          data: {
            project_id: nonexistentUuid,
            workspace_id: workspace.id,
            user_id: memberA.id,
          },
        })
      ).rejects.toMatchObject({ code: 'P2003' });

      await expect(
        prisma.project_members.create({
          data: {
            project_id: project.id,
            workspace_id: workspace.id,
            user_id: nonexistentUuid,
          },
        })
      ).rejects.toMatchObject({ code: 'P2003' });

      await prisma.project_members.createMany({
        data: [
          { project_id: project.id, workspace_id: workspace.id, user_id: memberA.id },
          { project_id: project.id, workspace_id: workspace.id, user_id: memberB.id },
        ],
      });

      // Deleting memberA cascades to their project_members row without affecting the project
      await prisma.users.delete({ where: { id: memberA.id } });
      const remainingAfterUserDelete = await prisma.project_members.findMany({
        where: { project_id: project.id },
      });
      expect(remainingAfterUserDelete).toHaveLength(1);
      expect(remainingAfterUserDelete[0].user_id).toBe(memberB.id);

      // Deleting the project cascades cleanly to remaining project_members rows
      await prisma.projects.delete({ where: { id: project.id } });
      const remainingAfterProjectDelete = await prisma.project_members.findMany({
        where: { project_id: project.id },
      });
      expect(remainingAfterProjectDelete).toHaveLength(0);
    });
  });

  describe('Strict Option B: explicit-only project_members', () => {
    it('stores no implicit membership: a restricted project has no project_members rows until one is explicitly inserted', async () => {
      const owner = await createTestUser('optb-owner');
      const admin = await createTestUser('optb-admin');
      const creator = await createTestUser('optb-creator');
      const workspace = await createTestWorkspace(owner.id);

      await prisma.workspace_members.createMany({
        data: [
          { workspace_id: workspace.id, user_id: admin.id, role: 'admin' },
          { workspace_id: workspace.id, user_id: creator.id, role: 'member' },
        ],
      });

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Board Confidential',
          normalized_name: normalizeProjectName('Board Confidential'),
          access_mode: 'selected_members',
          created_by: creator.id,
        },
      });

      // The database never derives membership from workspace role or created_by
      const initialRows = await prisma.project_members.findMany({
        where: { project_id: project.id },
      });
      expect(initialRows).toEqual([]);

      // Only an explicit row (e.g. a deliberate self-grant) creates a membership
      await prisma.project_members.create({
        data: { project_id: project.id, workspace_id: workspace.id, user_id: admin.id },
      });
      const afterSelfGrant = await prisma.project_members.findMany({
        where: { project_id: project.id },
      });
      expect(afterSelfGrant.map((row) => row.user_id)).toEqual([admin.id]);
    });

    it('cascades from workspace delete through projects to project_members', async () => {
      const owner = await createTestUser('optb-cascade-owner');
      const member = await createTestUser('optb-cascade-member');
      const workspace = await createTestWorkspace(owner.id);
      await addTestWorkspaceMember(workspace.id, member.id);

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Cascade Check',
          normalized_name: normalizeProjectName('Cascade Check'),
          access_mode: 'selected_members',
          created_by: owner.id,
        },
      });
      await prisma.project_members.createMany({
        data: [
          { project_id: project.id, workspace_id: workspace.id, user_id: owner.id },
          { project_id: project.id, workspace_id: workspace.id, user_id: member.id },
        ],
      });

      await prisma.workspaces.delete({ where: { id: workspace.id } });

      expect(await prisma.projects.findUnique({ where: { id: project.id } })).toBeNull();
      expect(
        await prisma.project_members.findMany({ where: { project_id: project.id } })
      ).toHaveLength(0);
    });

    it('replaces project_members atomically and rolls back the whole replacement if any insert fails', async () => {
      const owner = await createTestUser('optb-replace-owner');
      const memberA = await createTestUser('optb-replace-a');
      const memberB = await createTestUser('optb-replace-b');
      const workspace = await createTestWorkspace(owner.id);
      await addTestWorkspaceMember(workspace.id, memberA.id);
      await addTestWorkspaceMember(workspace.id, memberB.id);

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Atomic Replace',
          normalized_name: normalizeProjectName('Atomic Replace'),
          access_mode: 'selected_members',
          created_by: owner.id,
        },
      });
      await prisma.project_members.create({
        data: { project_id: project.id, workspace_id: workspace.id, user_id: memberA.id },
      });

      // Failing replacement: delete succeeds, createMany violates a composite FK -> everything rolls back
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.project_members.deleteMany({ where: { project_id: project.id } });
          await tx.project_members.createMany({
            data: [
              { project_id: project.id, workspace_id: workspace.id, user_id: memberB.id },
              { project_id: project.id, workspace_id: workspace.id, user_id: crypto.randomUUID() },
            ],
          });
        })
      ).rejects.toMatchObject({ code: 'P2003' });

      const afterRollback = await prisma.project_members.findMany({
        where: { project_id: project.id },
      });
      expect(afterRollback.map((row) => row.user_id)).toEqual([memberA.id]);

      // Successful replacement swaps the whole list in one transaction
      await prisma.$transaction(async (tx) => {
        await tx.project_members.deleteMany({ where: { project_id: project.id } });
        await tx.project_members.createMany({
          data: [{ project_id: project.id, workspace_id: workspace.id, user_id: memberB.id }],
        });
      });
      const afterReplace = await prisma.project_members.findMany({
        where: { project_id: project.id },
      });
      expect(afterReplace.map((row) => row.user_id)).toEqual([memberB.id]);
    });

    it('clears project_members when access_mode is switched back to all_members in one transaction', async () => {
      const owner = await createTestUser('optb-clear-owner');
      const member = await createTestUser('optb-clear-member');
      const workspace = await createTestWorkspace(owner.id);
      await addTestWorkspaceMember(workspace.id, member.id);

      const project = await prisma.projects.create({
        data: {
          workspace_id: workspace.id,
          name: 'Switch Back',
          normalized_name: normalizeProjectName('Switch Back'),
          access_mode: 'selected_members',
          created_by: owner.id,
        },
      });
      await prisma.project_members.createMany({
        data: [
          { project_id: project.id, workspace_id: workspace.id, user_id: owner.id },
          { project_id: project.id, workspace_id: workspace.id, user_id: member.id },
        ],
      });

      const updated = await prisma.$transaction(async (tx) => {
        await tx.project_members.deleteMany({ where: { project_id: project.id } });
        return tx.projects.update({
          where: { id: project.id },
          data: { access_mode: 'all_members' },
        });
      });

      expect(updated.access_mode).toBe('all_members');
      expect(
        await prisma.project_members.findMany({ where: { project_id: project.id } })
      ).toHaveLength(0);
    });
  });

  describe('Database-enforced workspace integrity for project_members (composite foreign keys)', () => {
    const PROJECT_FK = 'project_members_project_id_workspace_id_fkey';
    const MEMBER_FK = 'project_members_workspace_id_user_id_fkey';

    const expectFkViolation = async (promise, constraintName) => {
      let error;
      try {
        await promise;
      } catch (err) {
        error = err;
      }
      expect(error, 'expected PostgreSQL to reject the row').toBeDefined();
      expect(error.code).toBe('P2003');
      expect(`${error.message} ${JSON.stringify(error.meta ?? {})}`).toContain(constraintName);
    };

    const createRestrictedProject = (workspaceId, createdBy, name) =>
      prisma.projects.create({
        data: {
          workspace_id: workspaceId,
          name,
          normalized_name: normalizeProjectName(name),
          access_mode: 'selected_members',
          created_by: createdBy,
        },
      });

    it('accepts a row only when the project belongs to the stated workspace and the user is a member of it', async () => {
      const owner = await createTestUser('cfk-valid-owner');
      const member = await createTestUser('cfk-valid-member');
      const workspace = await createTestWorkspace(owner.id);
      await addTestWorkspaceMember(workspace.id, member.id);
      const project = await createRestrictedProject(workspace.id, owner.id, 'Valid Combination');

      const row = await prisma.project_members.create({
        data: { project_id: project.id, workspace_id: workspace.id, user_id: member.id },
      });

      expect(row.project_id).toBe(project.id);
      expect(row.workspace_id).toBe(workspace.id);
      expect(row.user_id).toBe(member.id);
    });

    it('rejects a user who is not a member of the stated workspace (user/workspace mismatch)', async () => {
      const ownerA = await createTestUser('cfk-user-owner-a');
      const ownerB = await createTestUser('cfk-user-owner-b');
      const outsider = await createTestUser('cfk-user-outsider');
      const workspaceA = await createTestWorkspace(ownerA.id, 'Workspace A');
      const workspaceB = await createTestWorkspace(ownerB.id, 'Workspace B');
      const projectA = await createRestrictedProject(workspaceA.id, ownerA.id, 'Only A');

      // ownerB belongs to workspace B only
      await expectFkViolation(
        prisma.project_members.create({
          data: { project_id: projectA.id, workspace_id: workspaceA.id, user_id: ownerB.id },
        }),
        MEMBER_FK
      );

      // A registered user who belongs to no workspace at all
      await expectFkViolation(
        prisma.project_members.create({
          data: { project_id: projectA.id, workspace_id: workspaceA.id, user_id: outsider.id },
        }),
        MEMBER_FK
      );

      // Workspace B membership does not help when the stated workspace is A
      await addTestWorkspaceMember(workspaceB.id, outsider.id);
      await expectFkViolation(
        prisma.project_members.create({
          data: { project_id: projectA.id, workspace_id: workspaceA.id, user_id: outsider.id },
        }),
        MEMBER_FK
      );

      expect(
        await prisma.project_members.findMany({ where: { project_id: projectA.id } })
      ).toHaveLength(0);
    });

    it('rejects a project that does not belong to the stated workspace (project/workspace mismatch)', async () => {
      const ownerA = await createTestUser('cfk-proj-owner-a');
      const ownerB = await createTestUser('cfk-proj-owner-b');
      const workspaceA = await createTestWorkspace(ownerA.id, 'Workspace A');
      const workspaceB = await createTestWorkspace(ownerB.id, 'Workspace B');
      const projectA = await createRestrictedProject(workspaceA.id, ownerA.id, 'Belongs To A');

      // ownerB IS a member of workspace B, but projectA lives in workspace A
      await expectFkViolation(
        prisma.project_members.create({
          data: { project_id: projectA.id, workspace_id: workspaceB.id, user_id: ownerB.id },
        }),
        PROJECT_FK
      );

      // A project in workspace B cannot be paired with workspace A either
      const projectB = await createRestrictedProject(workspaceB.id, ownerB.id, 'Belongs To B');
      await expectFkViolation(
        prisma.project_members.create({
          data: { project_id: projectB.id, workspace_id: workspaceA.id, user_id: ownerA.id },
        }),
        PROJECT_FK
      );

      expect(
        await prisma.project_members.findMany({
          where: { project_id: { in: [projectA.id, projectB.id] } },
        })
      ).toHaveLength(0);
    });

    it('cleans up project_members when a workspace membership is removed, only within that workspace', async () => {
      const ownerA = await createTestUser('cfk-cleanup-owner-a');
      const ownerB = await createTestUser('cfk-cleanup-owner-b');
      const traveler = await createTestUser('cfk-cleanup-traveler');
      const workspaceA = await createTestWorkspace(ownerA.id, 'Workspace A');
      const workspaceB = await createTestWorkspace(ownerB.id, 'Workspace B');
      await addTestWorkspaceMember(workspaceA.id, traveler.id);
      await addTestWorkspaceMember(workspaceB.id, traveler.id);

      const projectA = await createRestrictedProject(workspaceA.id, ownerA.id, 'Cleanup A');
      const projectB = await createRestrictedProject(workspaceB.id, ownerB.id, 'Cleanup B');
      await prisma.project_members.createMany({
        data: [
          { project_id: projectA.id, workspace_id: workspaceA.id, user_id: traveler.id },
          { project_id: projectB.id, workspace_id: workspaceB.id, user_id: traveler.id },
        ],
      });

      // Remove the traveler from workspace A only (leave / removal)
      await prisma.workspace_members.delete({
        where: {
          workspace_id_user_id: { workspace_id: workspaceA.id, user_id: traveler.id },
        },
      });

      expect(
        await prisma.project_members.findMany({ where: { project_id: projectA.id } })
      ).toHaveLength(0);
      const remaining = await prisma.project_members.findMany({
        where: { user_id: traveler.id },
      });
      expect(remaining.map((row) => row.project_id)).toEqual([projectB.id]);

      // The user account and both projects are untouched
      expect(await prisma.users.findUnique({ where: { id: traveler.id } })).not.toBeNull();
      expect(await prisma.projects.findUnique({ where: { id: projectA.id } })).not.toBeNull();

      // Re-joining the workspace does not resurrect the removed project membership
      await addTestWorkspaceMember(workspaceA.id, traveler.id);
      expect(
        await prisma.project_members.findMany({ where: { project_id: projectA.id } })
      ).toHaveLength(0);
    });

    it('cleans up project_members when a project is deleted, leaving other projects untouched', async () => {
      const owner = await createTestUser('cfk-delete-owner');
      const member = await createTestUser('cfk-delete-member');
      const workspace = await createTestWorkspace(owner.id);
      await addTestWorkspaceMember(workspace.id, member.id);

      const doomed = await createRestrictedProject(workspace.id, owner.id, 'Doomed');
      const survivor = await createRestrictedProject(workspace.id, owner.id, 'Survivor');
      await prisma.project_members.createMany({
        data: [
          { project_id: doomed.id, workspace_id: workspace.id, user_id: member.id },
          { project_id: survivor.id, workspace_id: workspace.id, user_id: member.id },
        ],
      });

      await prisma.projects.delete({ where: { id: doomed.id } });

      expect(
        await prisma.project_members.findMany({ where: { project_id: doomed.id } })
      ).toHaveLength(0);
      expect(
        await prisma.project_members.findMany({ where: { project_id: survivor.id } })
      ).toHaveLength(1);
    });

    it('blocks moving a project to another workspace while project_members rows reference it', async () => {
      const ownerA = await createTestUser('cfk-move-owner-a');
      const ownerB = await createTestUser('cfk-move-owner-b');
      const workspaceA = await createTestWorkspace(ownerA.id, 'Workspace A');
      const workspaceB = await createTestWorkspace(ownerB.id, 'Workspace B');
      const project = await createRestrictedProject(workspaceA.id, ownerA.id, 'Immovable');
      await prisma.project_members.create({
        data: { project_id: project.id, workspace_id: workspaceA.id, user_id: ownerA.id },
      });

      await expectFkViolation(
        prisma.projects.update({
          where: { id: project.id },
          data: { workspace_id: workspaceB.id },
        }),
        PROJECT_FK
      );
    });

    it('declares the expected keys: unchanged primary key plus the two composite foreign keys with ON DELETE CASCADE', async () => {
      const constraints = await prisma.$queryRaw`
        SELECT conname::text AS conname, pg_get_constraintdef(oid)::text AS def
        FROM pg_constraint
        WHERE conrelid = 'project_members'::regclass
        ORDER BY conname
      `;
      const byName = Object.fromEntries(constraints.map((c) => [c.conname, c.def]));

      expect(byName.project_members_pkey).toBe('PRIMARY KEY (project_id, user_id)');
      expect(byName[PROJECT_FK]).toBe(
        'FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE'
      );
      expect(byName[MEMBER_FK]).toBe(
        'FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members(workspace_id, user_id) ON DELETE CASCADE'
      );
      expect(byName.project_members_user_id_fkey).toBe(
        'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE'
      );
      // The old single-column project foreign key has been replaced
      expect(byName.project_members_project_id_fkey).toBeUndefined();

      const projectKeys = await prisma.$queryRaw`
        SELECT indexname::text AS indexname, indexdef::text AS indexdef
        FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'projects'
          AND indexname = 'uq_projects_id_workspace_id'
      `;
      expect(projectKeys).toHaveLength(1);
      expect(projectKeys[0].indexdef).toContain('UNIQUE');
      expect(projectKeys[0].indexdef).toContain('(id, workspace_id)');
    });
  });
});
