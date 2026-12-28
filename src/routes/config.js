/*
 * Copyright 2025 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

import putKv from '../storage/kv/put.js';
import getKv from '../storage/kv/get.js';
import { configPermissionPath, hasPermission, isDaOps } from '../utils/auth.js';
import { requestHlx6 } from '../utils/hlx6.js';

/**
 * Grants config access through either the resource CONFIG keyword or the org CONFIG keyword.
 * Site rules can grant additional access but cannot restrict an org config administrator.
 * @param {Object} daCtx DA context with the resource key, users and org-scoped ACLs.
 * @param {string} action Required config action.
 * @returns {boolean} Whether either config permission grants the action.
 */
export function hasConfigPermission(daCtx, action) {
  return hasPermission(daCtx, configPermissionPath(daCtx), action, true)
    || hasPermission(daCtx, 'CONFIG', action, true);
}

/**
 * Checks in AEM whether the caller administers the org. The API returns the org's users only to
 * the roles that can change its AEM config (admin and config_admin).
 * @param {{req: Request, env: Env, daCtx: DaCtx}} options Org config request and context.
 * @returns {Promise<{status: number, error?: string}|null>} Error response, or null if allowed.
 */
async function checkOrgAdmin({ req, env, daCtx }) {
  const resp = await requestHlx6(req, env, `${encodeURIComponent(daCtx.org)}/config.json`, { method: 'GET' });
  // An org without an AEM config has no admins to check against.
  if (resp.status === 404) return null;
  const config = resp.status === 200 ? await resp.json().catch(() => null) : null;
  if (config?.users) return null;
  if (config || resp.status === 403) {
    daCtx.aclCtx.actionSet.delete('write');
    return { status: 403 };
  }
  return { status: 503, error: `Could not look up the org admins (${resp.status}).` };
}

export async function postConfig({ req, env, daCtx }) {
  if (!hasConfigPermission(daCtx, 'write')) {
    return { status: 403 };
  }

  // Without a permissions sheet, the org config is managed by the org's AEM admins.
  if (daCtx.org && !daCtx.key && daCtx.aclCtx.pathLookup.size === 0
    && !daCtx.users.every((user) => isDaOps(env, user))) {
    const error = await checkOrgAdmin({ req, env, daCtx });
    if (error) return error;
  }

  return putKv(req, env, daCtx);
}

export async function getConfig({ env, daCtx }) {
  if (!hasConfigPermission(daCtx, 'read')) {
    return { status: 403 };
  }

  return getKv(env, daCtx);
}
