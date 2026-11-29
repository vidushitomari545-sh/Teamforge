import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma.js';

/**
 * Create a new workspace and assign the authenticated creator as owner
 * within a single database transaction.
 * POST /api/workspaces
 */
export const createWorkspace = async (req, res, next) => {
  const { name, description } = req.body;
  const userId = req.user.id;

  try {
    const { workspace, membership } = await prisma.$transaction(async (tx) => {
      const createdWorkspace = await tx.workspaces.create({
        data: {
          name,
          description,
          created_by: userId,
        },
        select: {
          id: true,
          name: true,
          description: true,
          created_by: true,
          created_at: true,
          updated_at: true,
        },
      });

      const createdMembership = await tx.workspace_members.create({
        data: {
          workspace_id: createdWorkspace.id,
          user_id: userId,
          role: 'owner',
        },
        select: {
          workspace_id: true,
          user_id: true,
          role: true,
          joined_at: true,
        },
      });

      return {
        workspace: createdWorkspace,
        membership: createdMembership,
      };
    });

    return res.status(201).json({
      status: 'success',
      message: 'Workspace created successfully.',
      data: {
        workspace: {
          id: workspace.id,
          name: workspace.name,
          description: workspace.description,
          createdBy: workspace.created_by,
          createdAt: workspace.created_at,
          updatedAt: workspace.updated_at,
        },
        membership: {
          workspaceId: membership.workspace_id,
          userId: membership.user_id,
          role: membership.role,
          joinedAt: membership.joined_at,
        },
      },
    });
  } catch (error) {
    console.error('[Workspace Controller Error] Failed to create workspace:', error);

    // Forward sanitized error to centralized errorHandler so internal Prisma/PostgreSQL details never leak
    const safeError = new Error('Unable to create workspace. Please try again later.');
    safeError.statusCode = 500;
    return next(safeError);
  }
};

/**
 * List all workspaces the authenticated user belongs to.
 * GET /api/workspaces
 */
export const listMyWorkspaces = async (req, res, next) => {
  const userId = req.user.id;

  try {
    const memberships = await prisma.workspace_members.findMany({
      where: {
        user_id: userId,
      },
      orderBy: {
        joined_at: 'desc',
      },
      select: {
        role: true,
        joined_at: true,
        workspaces: {
          select: {
            id: true,
            name: true,
            description: true,
            created_by: true,
            created_at: true,
            updated_at: true,
          },
        },
      },
    });

    const workspaces = memberships.map((membership) => ({
      id: membership.workspaces.id,
      name: membership.workspaces.name,
      description: membership.workspaces.description,
      createdBy: membership.workspaces.created_by,
      createdAt: membership.workspaces.created_at,
      updatedAt: membership.workspaces.updated_at,
      role: membership.role,
      joinedAt: membership.joined_at,
    }));

    return res.status(200).json({
      status: 'success',
      message: 'Workspaces retrieved successfully.',
      data: {
        workspaces,
      },
    });
  } catch (error) {
    console.error('[Workspace Controller Error] Failed to list workspaces:', error);

    const safeError = new Error('Unable to retrieve workspaces. Please try again later.');
    safeError.statusCode = 500;
    return next(safeError);
  }
};

/**
 * Retrieve a single workspace and its members if the authenticated user is a member.
 * Returns 404 for both nonexistent workspaces and non-members to prevent workspace ID enumeration.
 * GET /api/workspaces/:workspaceId
 */
export const getWorkspaceById = async (req, res, next) => {
  const { workspaceId } = req.params;
  const userId = req.user.id;

  try {
    const workspace = await prisma.workspaces.findFirst({
      where: {
        id: workspaceId,
        workspace_members: {
          some: {
            user_id: userId,
          },
        },
      },
      select: {
        id: true,
        name: true,
        description: true,
        created_by: true,
        created_at: true,
        updated_at: true,
        workspace_members: {
          orderBy: {
            joined_at: 'asc',
          },
          select: {
            user_id: true,
            role: true,
            joined_at: true,
            users: {
              select: {
                id: true,
                full_name: true,
                email: true,
              },
            },
          },
        },
      },
    });

    if (!workspace) {
      return res.status(404).json({
        status: 'fail',
        message: 'Workspace not found.',
      });
    }

    const currentMembership = workspace.workspace_members.find(
      (member) => member.user_id === userId
    );

    const members = workspace.workspace_members.map((member) => ({
      userId: member.user_id,
      fullName: member.users.full_name,
      email: member.users.email,
      role: member.role,
      joinedAt: member.joined_at,
    }));

    return res.status(200).json({
      status: 'success',
      message: 'Workspace retrieved successfully.',
      data: {
        workspace: {
          id: workspace.id,
          name: workspace.name,
          description: workspace.description,
          createdBy: workspace.created_by,
          createdAt: workspace.created_at,
          updatedAt: workspace.updated_at,
          role: currentMembership?.role,
          joinedAt: currentMembership?.joined_at,
          members,
        },
      },
    });
  } catch (error) {
    // PostgreSQL invalid UUID syntax surfaces as Prisma P2023; treat as not found
    if (error?.code === 'P2023') {
      return res.status(404).json({
        status: 'fail',
        message: 'Workspace not found.',
      });
    }

    console.error('[Workspace Controller Error] Failed to retrieve workspace:', error);

    const safeError = new Error('Unable to retrieve workspace. Please try again later.');
    safeError.statusCode = 500;
    return next(safeError);
  }
};

const createClientError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.isOperational = true;
  return error;
};

/**
 * Add an existing registered user to a workspace with the 'member' role.
 * Restricted exclusively to users holding the 'owner' role in that workspace.
 * POST /api/workspaces/:workspaceId/members
 */
export const addWorkspaceMember = async (req, res, next) => {
  const { workspaceId } = req.params;
  const { email } = req.body;
  const requesterId = req.user.id;

  try {
    const { member, targetUser } = await prisma.$transaction(async (tx) => {
      // 1. Verify workspace exists
      const workspace = await tx.workspaces.findUnique({
        where: { id: workspaceId },
        select: { id: true },
      });

      if (!workspace) {
        throw createClientError(404, 'Workspace not found.');
      }

      // 2. Verify requester membership & owner role (non-members get 404 to prevent ID enumeration)
      const requesterMembership = await tx.workspace_members.findUnique({
        where: {
          workspace_id_user_id: {
            workspace_id: workspaceId,
            user_id: requesterId,
          },
        },
        select: { role: true },
      });

      if (!requesterMembership) {
        throw createClientError(404, 'Workspace not found.');
      }

      if (requesterMembership.role !== 'owner') {
        throw createClientError(403, 'Only workspace owners can add members.');
      }

      // 3. Look up target registered user by normalized email
      const foundUser = await tx.users.findUnique({
        where: { email },
        select: {
          id: true,
          full_name: true,
          email: true,
        },
      });

      if (!foundUser) {
        throw createClientError(404, 'User with this email was not found.');
      }

      // 4. Reject duplicate membership cleanly before insert (DB composite PK also guards races)
      const existingMembership = await tx.workspace_members.findUnique({
        where: {
          workspace_id_user_id: {
            workspace_id: workspaceId,
            user_id: foundUser.id,
          },
        },
        select: { user_id: true },
      });

      if (existingMembership) {
        throw createClientError(409, 'User is already a member of this workspace.');
      }

      // 5. Persist membership with hardcoded 'member' role
      const createdMembership = await tx.workspace_members.create({
        data: {
          workspace_id: workspaceId,
          user_id: foundUser.id,
          role: 'member',
        },
        select: {
          workspace_id: true,
          user_id: true,
          role: true,
          joined_at: true,
        },
      });

      return {
        member: createdMembership,
        targetUser: foundUser,
      };
    });

    return res.status(201).json({
      status: 'success',
      message: 'Workspace member added successfully.',
      data: {
        member: {
          workspaceId: member.workspace_id,
          userId: member.user_id,
          fullName: targetUser.full_name,
          email: targetUser.email,
          role: member.role,
          joinedAt: member.joined_at,
        },
      },
    });
  } catch (error) {
    if (error?.isOperational) {
      return res.status(error.statusCode).json({
        status: 'fail',
        message: error.message,
      });
    }

    // Handle database-level composite PK duplicate race (workspace_id, user_id)
    if (error?.code === 'P2002') {
      return res.status(409).json({
        status: 'fail',
        message: 'User is already a member of this workspace.',
      });
    }

    // PostgreSQL invalid UUID syntax surfaces as Prisma P2023; treat as not found
    if (error?.code === 'P2023') {
      return res.status(404).json({
        status: 'fail',
        message: 'Workspace not found.',
      });
    }

    console.error('[Workspace Controller Error] Failed to add workspace member:', error);

    const safeError = new Error('Unable to add workspace member. Please try again later.');
    safeError.statusCode = 500;
    return next(safeError);
  }
};

const requireWorkspaceMembership = async (tx, workspaceId, userId) => {
  const workspace = await tx.workspaces.findUnique({
    where: { id: workspaceId },
    select: { id: true },
  });

  if (!workspace) {
    throw createClientError(404, 'Workspace not found.');
  }

  const membership = await tx.workspace_members.findUnique({
    where: {
      workspace_id_user_id: {
        workspace_id: workspaceId,
        user_id: userId,
      },
    },
    select: { role: true },
  });

  // Hide workspace existence from authenticated non-members
  if (!membership) {
    throw createClientError(404, 'Workspace not found.');
  }

  return membership;
};

const handleMemberMutationError = (error, res, next, logLabel, fallbackMessage) => {
  if (error?.isOperational) {
    return res.status(error.statusCode).json({
      status: 'fail',
      message: error.message,
    });
  }

  if (error?.code === 'P2023') {
    return res.status(404).json({
      status: 'fail',
      message: 'Workspace or member not found.',
    });
  }

  if (error?.code === 'P2025') {
    return res.status(404).json({
      status: 'fail',
      message: 'Workspace member not found.',
    });
  }

  if (error?.code === 'P2034') {
    return res.status(409).json({
      status: 'fail',
      message: 'Operation conflicted with a concurrent update. Please try again.',
    });
  }

  console.error(`[Workspace Controller Error] ${logLabel}:`, error);

  const safeError = new Error(fallbackMessage);
  safeError.statusCode = 500;
  return next(safeError);
};

/**
 * Promote or demote a workspace member between 'admin' and 'member'.
 * Restricted exclusively to the workspace owner; cannot change the owner's role.
 * Same-role updates succeed idempotently.
 * PATCH /api/workspaces/:workspaceId/members/:userId/role
 */
export const updateWorkspaceMemberRole = async (req, res, next) => {
  const { workspaceId, userId: targetUserId } = req.params;
  const { role } = req.body;
  const requesterId = req.user.id;

  try {
    const updatedMember = await prisma.$transaction(
      async (tx) => {
        const requesterMembership = await requireWorkspaceMembership(tx, workspaceId, requesterId);

        if (requesterMembership.role !== 'owner') {
          throw createClientError(403, 'Only workspace owners can manage member roles.');
        }

        const targetMembership = await tx.workspace_members.findUnique({
          where: {
            workspace_id_user_id: {
              workspace_id: workspaceId,
              user_id: targetUserId,
            },
          },
          select: {
            workspace_id: true,
            user_id: true,
            role: true,
            joined_at: true,
            users: {
              select: {
                id: true,
                full_name: true,
                email: true,
              },
            },
          },
        });

        if (!targetMembership) {
          throw createClientError(404, 'Workspace member not found.');
        }

        if (targetMembership.role === 'owner') {
          throw createClientError(
            409,
            'Workspace owner role cannot be changed. Transfer ownership instead.'
          );
        }

        // Idempotent success if the target already has the requested role
        if (targetMembership.role === role) {
          return targetMembership;
        }

        // Conditional update guarantees we never overwrite an 'owner' row under concurrency
        const updateResult = await tx.workspace_members.updateMany({
          where: {
            workspace_id: workspaceId,
            user_id: targetUserId,
            role: { in: ['admin', 'member'] },
          },
          data: { role },
        });

        if (updateResult.count === 0) {
          const latestTarget = await tx.workspace_members.findUnique({
            where: {
              workspace_id_user_id: {
                workspace_id: workspaceId,
                user_id: targetUserId,
              },
            },
            select: { role: true },
          });

          if (!latestTarget) {
            throw createClientError(404, 'Workspace member not found.');
          }

          throw createClientError(
            409,
            'Member role update conflicted with a concurrent update. Please try again.'
          );
        }

        return {
          ...targetMembership,
          role,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      }
    );

    return res.status(200).json({
      status: 'success',
      message: 'Workspace member role updated successfully.',
      data: {
        member: {
          workspaceId: updatedMember.workspace_id,
          userId: updatedMember.user_id,
          fullName: updatedMember.users.full_name,
          email: updatedMember.users.email,
          role: updatedMember.role,
          joinedAt: updatedMember.joined_at,
        },
      },
    });
  } catch (error) {
    return handleMemberMutationError(
      error,
      res,
      next,
      'Failed to update workspace member role',
      'Unable to update member role. Please try again later.'
    );
  }
};

/**
 * Remove a member from a workspace or leave the workspace (when target === requester).
 * Rules:
 * - Owner can remove admins and regular members, but cannot leave or remove themselves (409).
 * - Admin can remove regular members only (cannot remove other admins or owner), and can leave themselves.
 * - Member cannot remove other members, and can leave themselves.
 * - Nobody can remove the owner.
 * DELETE /api/workspaces/:workspaceId/members/:userId
 */
export const removeWorkspaceMember = async (req, res, next) => {
  const { workspaceId, userId: targetUserId } = req.params;
  const requesterId = req.user.id;
  const isSelf = targetUserId === requesterId;

  try {
    await prisma.$transaction(
      async (tx) => {
        const requesterMembership = await requireWorkspaceMembership(tx, workspaceId, requesterId);

        if (!isSelf && requesterMembership.role === 'member') {
          throw createClientError(403, 'Members do not have permission to remove other members.');
        }

        const targetMembership = await tx.workspace_members.findUnique({
          where: {
            workspace_id_user_id: {
              workspace_id: workspaceId,
              user_id: targetUserId,
            },
          },
          select: { role: true },
        });

        if (!targetMembership) {
          throw createClientError(404, 'Workspace member not found.');
        }

        if (targetMembership.role === 'owner') {
          if (isSelf) {
            throw createClientError(
              409,
              'Workspace owner must transfer ownership before leaving.'
            );
          }
          throw createClientError(403, 'The workspace owner cannot be removed.');
        }

        if (!isSelf && requesterMembership.role === 'admin' && targetMembership.role === 'admin') {
          throw createClientError(403, 'Admins cannot remove other admins.');
        }

        // Conditional delete guards against concurrent role promotion/ownership change
        let allowedRoleCondition;
        if (isSelf) {
          allowedRoleCondition = { not: 'owner' };
        } else if (requesterMembership.role === 'owner') {
          allowedRoleCondition = { in: ['admin', 'member'] };
        } else {
          allowedRoleCondition = 'member';
        }

        const deleteResult = await tx.workspace_members.deleteMany({
          where: {
            workspace_id: workspaceId,
            user_id: targetUserId,
            role: allowedRoleCondition,
          },
        });

        if (deleteResult.count === 0) {
          const latestTarget = await tx.workspace_members.findUnique({
            where: {
              workspace_id_user_id: {
                workspace_id: workspaceId,
                user_id: targetUserId,
              },
            },
            select: { role: true },
          });

          if (!latestTarget) {
            throw createClientError(404, 'Workspace member not found.');
          }

          throw createClientError(
            409,
            'Member removal conflicted with a concurrent update. Please try again.'
          );
        }
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      }
    );

    return res.status(200).json({
      status: 'success',
      message: isSelf
        ? 'You have left the workspace successfully.'
        : 'Workspace member removed successfully.',
      data: {
        workspaceId,
        userId: targetUserId,
      },
    });
  } catch (error) {
    return handleMemberMutationError(
      error,
      res,
      next,
      'Failed to remove workspace member',
      'Unable to remove workspace member. Please try again later.'
    );
  }
};
