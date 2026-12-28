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
import { createRemoteJWKSet, jwtVerify, jwksCache } from 'jose';

export async function logout({ daCtx, env }) {
  await Promise.all(daCtx.users.map((u) => env.DA_AUTH.delete(u.ident)));
  return { status: 200 };
}

export async function setUser(userId, expiration, reqHeaders, env) {
  const headers = new Headers(reqHeaders);
  // Local Cloudflare Struggles with this property and IMS
  headers.delete('cf-connecting-ip');

  let resp = await fetch(`${env.IMS_ORIGIN}/ims/profile/v1`, { headers });

  if (!resp.ok) {
    // Something went wrong - either with the connection or the token isn't valid
    // assume we are anon for now (but don't cache so we can try again next time)
    return null;
  }
  const json = await resp.json();

  // Now get the groups of the user
  resp = await fetch(`${env.IMS_ORIGIN}/ims/organizations/v5`, { headers });
  if (!resp.ok) {
    // Something went wrong - either with the connection or the token isn't valid
    // assume we are anon for now (but don't cache so we can try again next time)
    return null;
  }

  const organizationsJson = await resp.json();

  const orgs = [];
  for (const curOrg of organizationsJson) {
    const org = {
      orgName: curOrg.orgName,
      orgIdent: curOrg.orgRef.ident,
      groups: [],
    };
    for (const curGroup of curOrg.groups) {
      org.groups.push({
        groupName: curGroup.groupName,
      });
    }
    orgs.push(org);
  }

  const value = JSON.stringify({
    email: json.email,
    ident: json.userId,
    orgs,
  });

  try {
    await env.DA_AUTH.put(userId, value, { expiration });
  } catch (e) {
    // KV rejects expiration timestamps < 60s in the future (near-expiry tokens).
    // Log and continue — user is still authenticated, just not cached.
    // eslint-disable-next-line no-console
    console.error('Failed to cache user in KV', e);
  }
  return value;
}

/**
 * Retrieve cached IMS keys from KV Store
 * @param {*} env
 * @param {string} keysUrl
 * @returns {Promise<import('jose').ExportedJWKSCache>}
 */
async function getPreviouslyCachedJWKS(env, keysUrl) {
  const cachedJwks = await env.DA_AUTH.get(keysUrl);
  if (!cachedJwks) return {};

  return JSON.parse(cachedJwks);
}

/**
 * Store new set of IMS keys in the KV Store
 * @param {*} env
 * @param {string} keysUrl
 * @param {import('jose').ExportedJWKSCache} keysCache
 * @returns {Promise<void>}
 */
async function storeJWSInCache(env, keysUrl, keysCache) {
  try {
    await env.DA_AUTH.put(
      keysUrl,
      JSON.stringify(keysCache),
      {
        expirationTtl: 24 * 60 * 60, // 24 hours in seconds
      },
    );
  } catch (err) {
    // An error may be thrown if a write to the same key is made within 1 second
    // eslint-disable-next-line no-console
    console.error('Failed to store keys in cache', err);
  }
}

export async function getUsers(req, env) {
  const authHeader = req.headers?.get('authorization');
  if (!authHeader) return [{ email: 'anonymous' }];

  async function parseUser(token) {
    if (!token || token.trim().length === 0) return { email: 'anonymous' };

    let payload;
    try {
      const keysURL = `${env.IMS_ORIGIN}/ims/keys`;

      const keysCache = await getPreviouslyCachedJWKS(env, keysURL);
      const { uat } = keysCache;

      const jwks = createRemoteJWKSet(
        new URL(keysURL),
        {
          [jwksCache]: keysCache,
          cooldownDuration: 30000,
          cacheMaxAge: 24 * 60 * 60 * 1000, // 24 hours in milliseconds
        },
      );

      ({ payload } = await jwtVerify(token, jwks));

      if (uat !== keysCache.uat) {
        await storeJWSInCache(env, keysURL, keysCache);
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('IMS token offline verification failed:', e.code || e.name, e.message);
      return { email: 'anonymous' };
    }

    if (!payload) return { email: 'anonymous' };

    const {
      type,
      user_id: userId,
      created_at: createdAt,
      expires_in: expiresIn,
    } = payload;

    if (type !== 'access_token') return { email: 'anonymous' };

    const expires = Number(createdAt) + Number(expiresIn);
    const now = Date.now();

    if (expires < now) return { email: 'anonymous' };
    // Find the user in recent sessions
    let user = await env.DA_AUTH.get(userId);

    // If not found, add them to recent sessions
    if (!user) {
      const headers = new Headers(req.headers);
      headers.delete('authorization');
      headers.set('authorization', `Bearer ${token}`);
      // If not found, create them
      user = await setUser(userId, Math.floor(expires / 1000), headers, env);
    }

    // If there's still no user, make them anon.
    if (!user) return { email: 'anonymous' };

    // Finally, return whoever was made.
    return JSON.parse(user);
  }

  return Promise.all(
    authHeader.split(',')
      .map((auth) => auth.split(' ').pop())
      .map(parseUser),
  );
}

function getIdents(user) {
  const idents = [user.email];
  for (const org of user.orgs || []) {
    idents.push(org.orgIdent);
    idents.push(`${org.orgIdent}/${user.email}`);
    for (const group of org.groups || []) {
      idents.push(`${org.orgIdent}/${group.groupName}`);
    }
  }

  return idents.map((ident) => ident?.toLowerCase());
}

/**
 * Whether the user belongs to the DA ops org or is the DA ops bot, which can write everywhere.
 */
export function isDaOps(env, user) {
  const ops = [env.DA_OPS_IMS_ORG, env.DA_OPS_IMS_BOT_EMAIL]
    .flatMap((groups) => (groups || '').toLowerCase().split(','))
    .map((group) => group.trim())
    .filter((group) => group.length > 0);
  return getIdents(user).some((ident) => ops.includes(ident));
}

// A page's assets live in a dot-folder next to it (e.g. `foo.html`'s images live under
// `.foo/`). A grant on `foo`, `foo.html`, `foo/**` or `foo/+**` must also cover `.foo/**` so
// uploading to a page's asset folder doesn't require a separate ACL entry. DA's own dot folders
// (`.da/`, `.trash/`, ...) are never a page's asset folder.
const RESERVED_DOT_FOLDERS = ['da', 'da-versions', 'helix', 'snapshots', 'trash', 'versions'];

function dotFolderVariant(prefix) {
  const trimmed = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  const slashIdx = trimmed.lastIndexOf('/');
  const lastSegment = trimmed.slice(slashIdx + 1);
  if (!lastSegment || lastSegment.startsWith('.') || RESERVED_DOT_FOLDERS.includes(lastSegment)) {
    return null;
  }
  return `${trimmed.slice(0, slashIdx + 1)}.${lastSegment}/`;
}

// A CONFIG keyword (`CONFIG` or `/{site}/CONFIG`) grants read to anyone with access to the
// site/org (matched via a wildcard rule below), but write only if a rule targets the keyword
// itself explicitly. This keeps site content-write grants from implicitly unlocking config writes.
function isConfigKeyword(target) {
  return target === 'CONFIG' || target.endsWith('/CONFIG');
}

export function getUserActions(pathLookup, user, target) {
  const idents = getIdents(user);
  const isConfigTarget = isConfigKeyword(target);

  const plVals = idents.map((key) => pathLookup.get(key) || []);
  const actions = plVals.map((entries) => entries
    .find(({ path }) => {
      if (path.endsWith('/+**')) {
        const prefix = path.slice(0, -3);
        const dotPrefix = dotFolderVariant(prefix);
        return target.startsWith(prefix) || target === path.slice(0, -4)
          || (dotPrefix && target.startsWith(dotPrefix));
      }
      if (path.endsWith('/**')) {
        if (target.length < path.length) return false;
        const prefix = path.slice(0, -2);
        const dotPrefix = dotFolderVariant(prefix);
        return target.startsWith(prefix) || (dotPrefix && target.startsWith(dotPrefix));
      }
      const isHtml = path.endsWith('.html');
      const page = isHtml ? path.slice(0, -5) : path;
      const slashIdx = page.lastIndexOf('/');
      const name = page.slice(slashIdx + 1);
      const isPage = slashIdx > 0 && name && (isHtml || !name.includes('.'));
      const dotPrefix = isPage && dotFolderVariant(page);
      if (dotPrefix && target.startsWith(dotPrefix)) return true;
      if (target.endsWith('.html')) return target.slice(0, -5) === path || target === path;
      return target === path;
    }))
    .filter((a) => a);

  return {
    actions: new Set(actions.flatMap(({ actions: acts, path }) => {
      if (isConfigTarget && path !== target) return acts.filter((act) => act === 'read');
      return acts;
    })),
    trace: actions,
  };
}

function prepPathForSort(path) {
  if (path.endsWith('/+**')) return path.slice(0, -3);
  if (path.endsWith('/**')) return path.slice(0, -2);
  // An exact page rule also matches the page's dot folder, so rules on that folder must win.
  if (path.endsWith('.html')) return path.slice(0, -5);
  return path;
}

export function pathSorter({ path: path1 }, { path: path2 }) {
  const sp1 = prepPathForSort(path1);
  const sp2 = prepPathForSort(path2);
  return sp2.length - sp1.length || path2.endsWith('.html') - path1.endsWith('.html');
}

/**
 * The site of a config request, derived from its key (the path below the org).
 * For `/config/{org}` the key is empty (org config, no site). For
 * `/config/{org}/{site}` and `/config/{org}/{site}/...` the site is the first
 * key segment. Note that `daCtx.site` is unreliable here: for the bare
 * `/config/{org}/{site}` request the site name is parsed as the filename, leaving
 * `daCtx.site` undefined, so the key is the source of truth.
 */
function configSite(key) {
  const [site] = (key || '').split('/').filter((part) => part.length > 0);
  return site;
}

/**
 * The keyword path naming the config resource of the given request: the per-site
 * `/{site}/CONFIG` for site config, or the org-level `CONFIG` for org config. The
 * `CONFIG` portion is always uppercase so it cannot collide with a content path.
 * Access is granted via this keyword OR the org `CONFIG` keyword (see the config route).
 */
export function configPermissionPath(daCtx) {
  const site = configSite(daCtx.key);
  return site ? `/${site}/CONFIG` : 'CONFIG';
}

export async function getAclCtx(env, org, users, key, api) {
  const pathLookup = new Map();

  if (api === 'logout') {
    return {
      pathLookup,
      actionSet: new Set(['read']),
    };
  }

  let props;
  try {
    props = await env.DA_CONFIG?.get(org, { type: 'json' });
  } catch {
    // KV rejects keys longer than 512 bytes (e.g. IMS auth fragments leaking into the URL path).
    // Treat as no config found — deny all access rather than propagating a 500.
    return { pathLookup, actionSet: new Set() };
  }

  if (props && props[':type'] === 'sheet' && props[':sheetname'] === 'permissions') {
    // It's a single-sheet, move the data to the right place
    props.permissions = { data: props.data };
  }

  if (!props?.permissions?.data) {
    return {
      pathLookup,
      actionSet: new Set(['read', 'write']),
    };
  }

  if (env.DA_OPS_IMS_ORG) {
    props.permissions.data.push({
      path: 'CONFIG',
      groups: env.DA_OPS_IMS_ORG,
      actions: 'write',
    });
    props.permissions.data.push({
      path: '/ + **',
      groups: env.DA_OPS_IMS_ORG,
      actions: 'write',
    });
  }

  if (env.DA_OPS_IMS_BOT_EMAIL) {
    props.permissions.data.push({
      path: 'CONFIG',
      groups: env.DA_OPS_IMS_BOT_EMAIL,
      actions: 'write',
    });
    props.permissions.data.push({
      path: '/ + **',
      groups: env.DA_OPS_IMS_BOT_EMAIL,
      actions: 'write',
    });
  }

  const aclTrace = [];
  props.permissions.data.forEach(({ path, groups, actions }) => {
    if (!path || !groups) return;

    // The ACLTRACE keyword is handled specially as its used for every request
    if (path.trim() === 'ACLTRACE' && actions?.includes('read')) {
      groups.split(',').forEach((g) => aclTrace.push(g.trim().toLowerCase()));
      return; // Don't add it to the list of paths
    }

    let effectivePath = path.replace(/ /g, '');
    if (effectivePath.endsWith('/') && effectivePath.length > 1) {
      effectivePath = effectivePath.slice(0, -1);
    }

    groups.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0).forEach((g) => {
      const group = g.toLowerCase();
      if (!pathLookup.has(group)) pathLookup.set(group, []);
      const groupEntries = pathLookup.get(group);
      const effectiveActions = actions
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
        .flatMap((entry) => (entry === 'write' ? ['read', 'write'] : [entry]));

      const existingEntry = groupEntries.find((e) => e.path === effectivePath);
      if (existingEntry) {
        const merged = new Set([...existingEntry.actions, ...effectiveActions]);
        existingEntry.actions = [...merged];
      } else {
        groupEntries.push({
          group,
          path: effectivePath,
          actions: effectiveActions,
        });
      }
    });
  });
  pathLookup.forEach((value) => value.sort(pathSorter));

  // Do a lookup for the base key, we always need this info
  let k;
  if (api === 'config') {
    const site = configSite(key);
    k = site ? `/${site}/CONFIG` : 'CONFIG';
  } else {
    k = key.startsWith('/') ? key : `/${key}`;
  }

  const [firstUser, ...otherUsers] = users;
  let actionSet;
  let actionTrace;
  if (firstUser) {
    const fa = getUserActions(pathLookup, firstUser, k);
    actionSet = fa.actions;
    actionTrace = fa.trace;
    otherUsers.forEach((u) => {
      const ua = getUserActions(pathLookup, u, k);
      actionSet = actionSet.intersection(ua.actions);
      ua.trace.forEach((t) => actionTrace.push(t));
    });

    // Site CONFIG access can also come from the org-level CONFIG keyword (see
    // hasConfigPermission in the config route). Mirror that OR here so the cached
    // actionSet - exposed to clients via the X-da-actions/X-da-child-actions headers -
    // matches what the config route actually allows.
    if (api === 'config' && k !== 'CONFIG') {
      let orgActionSet = getUserActions(pathLookup, firstUser, 'CONFIG').actions;
      otherUsers.forEach((u) => {
        orgActionSet = orgActionSet.intersection(getUserActions(pathLookup, u, 'CONFIG').actions);
      });
      actionSet = actionSet.union(orgActionSet);
    }
  } else {
    actionSet = new Set();
  }

  // Expose the action trace or not?
  actionTrace = users.every((u) => aclTrace.includes(u.email?.toLowerCase()))
    ? actionTrace
    : undefined;

  if (api === 'config' || api === 'versionsource') {
    actionSet.add('read');
  }

  // // TODO maybe we should turn the order around because it's more likely to have read
  // // permission on the content than explicitly on CONFIG

  // // If the user doesn't have read persmissions on config, get them from the content
  // const pathActions =
  //   getAllUserActions(pathLookup, users, key.startsWith('/') ? key : `/${key}`);
  // if (pathActions.actionSet.has('read')) {
  //   actionSet.add('read');
  //   actionTrace = pathActions.actionTrace;
  // }

  return { pathLookup, actionSet, actionTrace };
}

export function getUserChildRules(pathLookup, ident, key) {
  const dk = key.endsWith('/') ? key : `${key}/`;
  const dirKey = dk.startsWith('/') ? dk : `/${dk}`;

  const rules = pathLookup.get(ident) || [];
  const pr1 = rules.filter((r) => r.path.startsWith(dirKey));
  const pr2 = pr1.filter((r) => r.path.lastIndexOf('/') === (dirKey.length - 1));

  const wildcardFound = pr2.some((r) => r.path.endsWith('**'));
  if (!wildcardFound && dirKey.lastIndexOf('/') > 0) {
    // remove last pathsegment from dirkey
    const dirKeyParent = dirKey.substring(0, dirKey.slice(0, -1).lastIndexOf('/')).concat('/');

    const parentRules = getUserChildRules(pathLookup, ident, dirKeyParent);
    const parentWildCardRules = parentRules.filter((r) => r.path.endsWith('**'));
    pr2.push(...parentWildCardRules);
  }
  return pr2;
}

export function getChildRules(daCtx) {
  const storedRules = daCtx.aclCtx.childRules;
  if (storedRules) return;

  const pd = daCtx.key.endsWith('/') ? daCtx.key : daCtx.key.concat('/');
  const probeDir = pd.startsWith('/') ? pd : '/'.concat(pd);

  if (daCtx.aclCtx.pathLookup.size === 0) {
    // If there are no acls, everyone can access

    // eslint-disable-next-line no-param-reassign
    daCtx.aclCtx.childRules = [`${probeDir}**=read,write`];
    return;
  }

  const probeKey = probeDir.concat('acl.probe');
  const actionSets = [];
  for (const u of daCtx.users) {
    const { actions } = getUserActions(daCtx.aclCtx.pathLookup, u, probeKey);
    actionSets.push(actions);
  }

  let resultSet;
  if (actionSets.length === 0) {
    resultSet = new Set();
  } else {
    resultSet = actionSets.shift();
    for (const as of actionSets) {
      resultSet = resultSet.intersection(as);
    }
  }

  // eslint-disable-next-line no-param-reassign
  daCtx.aclCtx.childRules = [`${probeDir}**=${[...resultSet].join(',')}`];
}

/**
 * Whether the user has `action` on some path at or below `path` (a descendant,
 * or `path` itself). Used to let a listing of an ancestor folder proceed even
 * when the user has no permission on the folder itself - e.g. a user granted
 * read on `/folder2/a/b/c` only should still see `folder2` when listing `/`.
 * Keyword paths (CONFIG, ACLTRACE) are ignored since they don't represent
 * content and must not leak directory visibility.
 */
export function hasDescendantPermission(daCtx, path, action = 'read') {
  if (path === null || path === undefined) return false;
  const { pathLookup } = daCtx.aclCtx;
  if (pathLookup.size === 0) return true;

  const p = !path.startsWith('/') ? `/${path}` : path;
  const dirKey = p === '/' ? '/' : `${p.endsWith('/') ? p.slice(0, -1) : p}/`;

  return daCtx.users.every((u) => getIdents(u).some((ident) => (pathLookup.get(ident) || [])
    .some((r) => {
      if (!r.path.startsWith('/')) return false;
      if (r.path === 'CONFIG' || r.path.endsWith('/CONFIG')) return false;
      if (!r.actions.includes(action)) return false;

      let base = r.path;
      if (base.endsWith('/+**')) base = base.slice(0, -3);
      else if (base.endsWith('/**')) base = base.slice(0, -2);
      else base = base.endsWith('/') ? base : `${base}/`;

      return base.startsWith(dirKey);
    })));
}

export function hasPermission(daCtx, path, action, keywordPath = false) {
  if (path === null || path === undefined) return false;
  if (daCtx.aclCtx.pathLookup.size === 0) {
    return true;
  }

  const isKeyword = keywordPath || path === 'CONFIG';
  const p = !path.startsWith('/') && !isKeyword ? `/${path}` : path;
  const k = daCtx.key.startsWith('/') ? daCtx.key : `/${daCtx.key}`;

  // is it the path from the context? then return the cached value
  if (k === p) {
    return daCtx.aclCtx.actionSet.has(action);
  }

  // The path is a sub-path which can happen during bulk operations
  return daCtx.users
    .every((u) => getUserActions(daCtx.aclCtx.pathLookup, u, p).actions.has(action));
}
