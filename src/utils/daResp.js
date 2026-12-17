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
import normalizeCharset from './charset.js';

/**
 * Creates a response
 * @param status
 * @param body
 * @param contentType
 * @param contentLength
 * @param metadata
 * @param etag
 * @param ctx
 * @returns {Response}
 */
export default function daResp({
  status,
  body,
  contentType = 'application/json',
  contentLength,
  metadata,
  etag,
  continuationToken,
  error,
}, ctx = null) {
  const headers = new Headers();
  headers.append('Access-Control-Allow-Origin', '*');
  headers.append('Access-Control-Allow-Methods', 'HEAD, GET, PUT, POST, DELETE');
  // The '*' wildcard never covers Authorization (Fetch spec), so it must be listed explicitly
  headers.append('Access-Control-Allow-Headers', 'Authorization, *');
  headers.append('Access-Control-Expose-Headers', 'X-da-actions, X-da-child-actions, X-da-acltrace, X-da-id, da-continuation-token, ETag, x-error');
  headers.append('Content-Type', normalizeCharset(contentType));
  // Revalidate on every use: otherwise browsers heuristically cache GET/HEAD and go stale
  headers.append('Cache-Control', 'private, no-cache');
  headers.append('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox");
  if (contentLength) {
    headers.append('Content-Length', contentLength);
  }
  if (metadata?.id) {
    headers.append('X-da-id', metadata.id);
  }

  if (metadata?.LastModified) {
    headers.append('Last-Modified', new Date(metadata.LastModified).toUTCString());
  }

  if (etag) {
    headers.append('ETag', etag);
  }
  if (continuationToken) {
    headers.append('da-continuation-token', continuationToken);
  }

  if (status >= 500 && error) {
    headers.append('x-error', error);
  }

  if (ctx?.aclCtx && status < 500) {
    headers.append('X-da-actions', `/${ctx.key}=${[...ctx.aclCtx.actionSet]}`);

    if (ctx.aclCtx.childRules) {
      headers.append('X-da-child-actions', ctx.aclCtx.childRules.join(';'));
    }
    if (ctx.aclCtx.actionTrace) {
      headers.append('X-da-acltrace', JSON.stringify(ctx.aclCtx.actionTrace));
    }
  }

  // 304 Not Modified responses must not have a body per RFC 7232
  const responseBody = status === 304 ? null : body;

  return new Response(responseBody, { status, headers });
}
