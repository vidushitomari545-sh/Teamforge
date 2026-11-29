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
    it('exposes the projects model, scalar fields, and relations in Prisma Client', () => {
      expect(Prisma.ModelName.projects).toBe('projects');
      expect(prisma.projects).toBeDefined();

      expect(Prisma.ProjectsScalarFieldEnum).toEqual({
        id: 'id',
        workspace_id: 'workspace_id',
        name: 'name',
        normalized_name: 'normalized_name',
        description: 'description',
        status: 'status',
        created_by: 'created_by',
        created_at: 'created_at',
        updated_at: 'updated_at',
      });

      const projectsModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'projects');
      const workspacesModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'workspaces');
      const usersModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'users');

      expect(projectsModel).toBeDefined();
      expect(projectsModel.fields.map((f) => f.name)).toEqual(
        expect.arrayContaining([
          'id',
          'workspace_id',
          'name',
          'normalized_name',
          'description',
          'status',
          'created_by',
          'created_at',
          'updated_at',
          'workspaces',
          'users',
        ])
      );
      expect(workspacesModel.fields.some((f) => f.name === 'projects')).toBe(true);
      expect(usersModel.fields.some((f) => f.name === 'projects')).toBe(true);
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
});
