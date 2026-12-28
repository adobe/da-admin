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
 * Asks AEM whether the caller can save the config of an org without a permissions sheet. The API
 * returns the org's users only to the roles that can change its AEM config (admin, config_admin).
 * @param {{req: Request, env: Env, daCtx: DaCtx}} options Org config request and context.
 * @returns {Promise<boolean>} Whether the caller can save the org config.
 * @throws {Error} If the lookup fails.
 */
async function canSaveOrgConfig({ req, env, daCtx }) {
  const resp = await requestHlx6(req, env, `${encodeURIComponent(daCtx.org)}/config.json`, { method: 'GET' });
  if (resp.status === 403) return false;
  // An org without an AEM config has no admins to check against.
  if (resp.status === 404) return true;
  if (resp.status !== 200) throw new Error(`Unexpected status ${resp.status}`);
  const { users } = await resp.json();
  return !!users;
}

export async function postConfig({ req, env, daCtx }) {
  if (!hasConfigPermission(daCtx, 'write')) {
    return { status: 403 };
  }

  // Without a permissions sheet, the org config is managed by the org's AEM admins.
  if (daCtx.org && !daCtx.key && daCtx.aclCtx.pathLookup.size === 0
    && !daCtx.users.every((user) => isDaOps(env, user))) {
    try {
      if (!await canSaveOrgConfig({ req, env, daCtx })) {
        daCtx.aclCtx.actionSet.delete('write');
        return { status: 403 };
      }
    } catch (e) {
      console.error('Org admin lookup failed', daCtx.org, e.message);
      return { status: 503, error: 'Could not look up the org admins.' };
    }
  }

  return putKv(req, env, daCtx);
}

export async function getConfig({ env, daCtx }) {
  if (!hasConfigPermission(daCtx, 'read')) {
    return { status: 403 };
  }

  return getKv(env, daCtx);
}
