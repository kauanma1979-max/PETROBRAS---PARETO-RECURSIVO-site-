import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DEFAULT_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycby_152Iu-WYfPjxdnkVRuiIx8I3rYp45TJYLLU1uHO5qvRzZX0hWWrmc6KX9Gws9kfG/exec';

const ALLOWED_APPS_SCRIPT_HOSTS = new Set([
  'script.google.com',
  'script.googleusercontent.com',
]);

function validateAppsScriptEndpoint(rawUrl: unknown): string {
  const candidate =
    typeof rawUrl === 'string' && rawUrl.trim()
      ? rawUrl.trim()
      : (process.env.APPS_SCRIPT_URL || DEFAULT_SCRIPT_URL).trim();

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('URL do Google Apps Script inválida.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('A URL do Google Apps Script deve usar HTTPS.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Credenciais embutidas na URL não são permitidas.');
  }

  if (!ALLOWED_APPS_SCRIPT_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('Host da URL não permitido para sincronização Apps Script.');
  }

  if (
    parsed.hostname.toLowerCase() === 'script.google.com' &&
    (!parsed.pathname.startsWith('/macros/s/') || !parsed.pathname.endsWith('/exec'))
  ) {
    throw new Error('O endpoint do Google Apps Script deve seguir o formato /macros/s/.../exec.');
  }

  return parsed.toString();
}

function isHtmlLikeResponse(text: string): boolean {
  const trimmed = text.trim().toLowerCase();
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html');
}

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/drive-sync/status', (_req, res) => {
    res.setHeader('x-petrobras-drive-proxy', '1');
    res.json({
      ok: true,
      proxyAvailable: true,
      secretConfigured: Boolean((process.env.APPS_SCRIPT_SECRET || '').trim()),
      defaultEndpoint: (process.env.APPS_SCRIPT_URL || DEFAULT_SCRIPT_URL).trim(),
    });
  });

  app.post('/api/drive-sync/request', async (req, res) => {
    res.setHeader('x-petrobras-drive-proxy', '1');

    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_REQUEST',
          error: 'Corpo da requisição inválido.',
        });
      }

      const action = body.action;
      if (action !== 'init' && action !== 'read' && action !== 'save') {
        return res.status(400).json({
          success: false,
          code: 'INVALID_ACTION',
          error: 'Ação de sincronização inválida. Use init, read ou save.',
        });
      }

      const endpoint = validateAppsScriptEndpoint(body.endpoint);
      const serverSecret = (process.env.APPS_SCRIPT_SECRET || '').trim();

      const fileName =
        typeof body.fileName === 'string' && body.fileName.trim()
          ? body.fileName.trim()
          : 'Petrobras_Enfase_Operacao_Jr.json';
      const folderName =
        typeof body.folderName === 'string' && body.folderName.trim()
          ? body.folderName.trim()
          : 'BACKUP_PETROBRAS';
      const fileId =
        typeof body.fileId === 'string' && body.fileId.trim() ? body.fileId.trim() : '';

      let upstreamResp: Response;

      if (action === 'init' || action === 'read') {
        const targetUrl = new URL(endpoint);
        targetUrl.searchParams.set('action', action);
        targetUrl.searchParams.set('envelope', '1');
        targetUrl.searchParams.set('fileName', fileName);
        targetUrl.searchParams.set('folderName', folderName);
        if (fileId) targetUrl.searchParams.set('fileId', fileId);
        if (body.operationId && typeof body.operationId === 'string') {
          targetUrl.searchParams.set('operationId', body.operationId);
        }
        if (body.clientId && typeof body.clientId === 'string') {
          targetUrl.searchParams.set('clientId', body.clientId);
        }
        if (serverSecret) {
          targetUrl.searchParams.set('secret', serverSecret);
        }
        targetUrl.searchParams.set('_', String(Date.now()));

        upstreamResp = await fetch(targetUrl.toString(), {
          method: 'GET',
          redirect: 'follow',
        });
      } else {
        if (!body.payload || typeof body.payload !== 'object') {
          return res.status(400).json({
            success: false,
            code: 'MISSING_PAYLOAD',
            error: 'Payload JSON de backup ausente para salvamento.',
          });
        }

        const writeEnvelope: Record<string, unknown> = {
          __driveWriteRequest: true,
          action: 'save',
          targetFileId: fileId || null,
          expectedFileName: fileName,
          expectedFolder: folderName,
          expectedRevision:
            typeof body.expectedRevision === 'number' && Number.isFinite(body.expectedRevision)
              ? body.expectedRevision
              : null,
          operationId: typeof body.operationId === 'string' ? body.operationId : undefined,
          clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
          allowCreateIfMissing:
            typeof body.allowCreateIfMissing === 'boolean'
              ? body.allowCreateIfMissing
              : !fileId,
          payload: body.payload,
        };

        if (serverSecret) {
          writeEnvelope.secret = serverSecret;
        }

        upstreamResp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8',
          },
          body: JSON.stringify(writeEnvelope),
          redirect: 'follow',
        });
      }

      const rawText = await upstreamResp.text();

      if (!upstreamResp.ok) {
        return res.status(upstreamResp.status === 409 ? 409 : 502).json({
          success: false,
          code: 'UPSTREAM_HTTP_ERROR',
          error: `Falha na comunicação com o Google Apps Script (HTTP ${upstreamResp.status}).`,
        });
      }

      if (isHtmlLikeResponse(rawText)) {
        return res.status(502).json({
          success: false,
          code: 'NON_JSON_RESPONSE',
          error:
            'O Google Apps Script retornou uma página HTML em vez de JSON. Verifique se a implantação está publicada para "Qualquer pessoa" e com o Código.gs atualizado.',
        });
      }

      let parsed: any;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return res.status(502).json({
          success: false,
          code: 'INVALID_JSON',
          error: 'Resposta não-JSON recebida do Google Apps Script.',
        });
      }

      if (parsed && parsed.code === 'REVISION_CONFLICT') {
        return res.status(409).json(parsed);
      }

      if (parsed && (parsed.success === false || parsed.error)) {
        const status =
          parsed.code === 'UNAUTHORIZED'
            ? 401
            : parsed.code === 'FILE_NOT_FOUND'
            ? 404
            : 400;
        return res.status(status).json(parsed);
      }

      return res.status(200).json(parsed);
    } catch (err: any) {
      const message = err?.message || 'Erro interno ao contatar o Google Apps Script.';
      const status =
        message.includes('URL') || message.includes('Host') || message.includes('HTTPS')
          ? 400
          : 502;
      return res.status(status).json({
        success: false,
        code: status === 400 ? 'INVALID_ENDPOINT' : 'CONNECTION_FAILED',
        error: message,
      });
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
