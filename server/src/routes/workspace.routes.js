import { Router } from 'express';
import {
  createWorkspace,
  listMyWorkspaces,
  getWorkspaceById,
  addWorkspaceMember,
  updateWorkspaceMemberRole,
  removeWorkspaceMember,
} from '../controllers/workspace.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { csrfProtection } from '../middleware/csrfProtection.js';
import { validate } from '../middleware/validate.js';
import {
  createWorkspaceSchema,
  addWorkspaceMemberSchema,
  updateWorkspaceMemberRoleSchema,
  removeWorkspaceMemberSchema,
} from '../validators/workspace.validator.js';

const router = Router();

// List workspaces for the authenticated user (Read-only, Authenticated)
router.get('/', requireAuth, listMyWorkspaces);

// Retrieve a single workspace with its members (Read-only, Authenticated member only)
router.get('/:workspaceId', requireAuth, getWorkspaceById);

// Create a new workspace (Authenticated + CSRF protected)
router.post('/', csrfProtection, requireAuth, validate(createWorkspaceSchema), createWorkspace);

// Add an existing registered user to a workspace (Owner only, Authenticated + CSRF protected)
router.post(
  '/:workspaceId/members',
  csrfProtection,
  requireAuth,
  validate(addWorkspaceMemberSchema),
  addWorkspaceMember
);

// Promote or demote a workspace member (Owner only, Authenticated + CSRF protected)
router.patch(
  '/:workspaceId/members/:userId/role',
  csrfProtection,
  requireAuth,
  validate(updateWorkspaceMemberRoleSchema),
  updateWorkspaceMemberRole
);

// Remove a workspace member or leave the workspace (Authenticated + CSRF protected)
router.delete(
  '/:workspaceId/members/:userId',
  csrfProtection,
  requireAuth,
  validate(removeWorkspaceMemberSchema),
  removeWorkspaceMember
);

export default router;
