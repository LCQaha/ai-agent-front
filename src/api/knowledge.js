const base = '/api/ai/kb';

export class KnowledgeApiError extends Error {
  constructor(status, message, resendAt = 0) {
    super(message);
    this.status = status;
    this.resendAt = resendAt;
  }
}

async function request(path, { method = 'POST', body, grant, taskToken, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (grant) headers.Authorization = 'Bearer ' + grant;
  if (taskToken) headers['X-Task-Token'] = taskToken;
  const response = await fetch(base + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store', signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const hints = {
      404: '未找到知识库上传接口或任务，请确认后端已启用 kb 配置。',
      502: '维护平台未收到后端响应，请检查 Spring Boot 是否已启动，以及前端代理的后端地址。',
    };
    const retry = response.headers.get('Retry-After');
    const retryAt = /^\d+$/.test(retry ?? '') ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    throw new KnowledgeApiError(response.status, error.detail || error.message || hints[response.status]
      || '知识库请求失败（HTTP ' + response.status + '）。', Date.parse(error.resendAt) || retryAt || 0);
  }
  return response;
}

async function api(path, options) {
  return (await request(path, options)).json();
}

export function requestCode() {
  return api('/upload-auth/challenges', { body: {} });
}

export function readCodeStatus() {
  return api('/upload-auth/status', { method: 'GET' });
}

export function verifyCode(challengeId, code) {
  return api('/upload-auth/verify', { body: { challengeId, code } });
}

export function requestUpload(file, grant, relativePath, sha256, requestId, taskToken) {
  return api('/imports', {
    grant, taskToken,
    body: { filename: file.name, relativePath, sha256, requestId, size: file.size, contentType: file.type || 'application/octet-stream' },
  });
}

export function requestPart(ticket, partNumber, grant) {
  return api('/imports/' + encodeURIComponent(ticket.taskId) + '/parts/' + partNumber, {
    taskToken: ticket.taskToken, grant,
  });
}

export function completeUpload(ticket, parts) {
  return api('/imports/' + encodeURIComponent(ticket.taskId) + '/complete', {
    taskToken: ticket.taskToken,
    body: ticket.uploadMode === 'multipart' ? { parts } : {},
  });
}

export function readUpload(ticket) {
  return api('/imports/' + encodeURIComponent(ticket.taskId), {
    method: 'GET', taskToken: ticket.taskToken,
  });
}

// Only signed storage headers travel to RustFS. The payload remains a browser File or Blob slice.
export function putToStorage(ticket, body, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.upload.onprogress = event => onProgress(event.loaded);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve(request.getResponseHeader('ETag'));
      } else {
        reject(new StorageUploadError(request.status));
      }
    };
    request.onerror = () => reject(new Error('连接 RustFS 失败，请检查网络及上传端口的跨域配置。'));
    request.onabort = () => reject(new Error('文件传输已取消。'));
    request.open('PUT', ticket.url);
    for (const [key, value] of Object.entries(ticket.headers || {})) {
      // Browsers set Host and Content-Length on their own.
      if (!['host', 'content-length'].includes(key.toLowerCase())) {
        request.setRequestHeader(key, value);
      }
    }
    request.send(body);
  });
}

export class StorageUploadError extends Error {
  constructor(status) {
    super('RustFS 拒绝本次上传（HTTP ' + status + '）。');
    this.status = status;
  }
}

export function listKnowledgeFiles(parent, offset, grant) {
  const params = new URLSearchParams({ parent, offset: String(offset) });
  return api('/files?' + params, { method: 'GET', grant });
}

export function readKnowledgeFile(documentId, grant) {
  return api('/files/' + encodeURIComponent(documentId), { method: 'GET', grant });
}

export function getKnowledgeDownload(documentId, grant) {
  return api('/files/' + encodeURIComponent(documentId) + '/download', { method: 'GET', grant });
}

export async function deleteKnowledgeFile(documentId, grant) {
  const response = await request('/files/' + encodeURIComponent(documentId), { method: 'DELETE', grant });
  return response.status;
}

export async function deleteKnowledgeDirectory(path, grant) {
  const params = new URLSearchParams({ path });
  const response = await request('/directories?' + params, { method: 'DELETE', grant });
  return response.status;
}

export function readKnowledgeIndex(documentId, grant, signal) {
  return api('/files/' + encodeURIComponent(documentId) + '/index', { method: 'GET', grant, signal });
}

export function enqueueKnowledgeIndex(documentId, grant, signal) {
  return api('/files/' + encodeURIComponent(documentId) + '/index', { grant, signal });
}
