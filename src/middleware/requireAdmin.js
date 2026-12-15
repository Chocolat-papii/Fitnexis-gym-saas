// src/middleware/requireAdmin.js
import {canonicalRole,GYM_ROLES,gymHomeForRole} from "../security/roles.js";
import { getGymSession } from './requireAuth.js';

export const requireAdmin = (req, res, next) => {
  if (!req.user || !GYM_ROLES.includes(canonicalRole(req.user.role)) || req.user.role === "member") {
    return res.status(403).json({
      error: "admin_required",
      message: "You are not authorized to perform this action."
    });
  }

  next();
};

export const redirectLoggedIn = async (req, res, next) => {
  if (!req.cookies?.token) return next();
  try {
    const { user } = await getGymSession(req);
    return user ? res.redirect(gymHomeForRole(user.role)) : next();
  } catch (error) {
    return next(error);
  }
};
