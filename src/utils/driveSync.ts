/**
 * Google Drive Cloud Synchronization Utility — PETROBRAS PARETO RECURSIVO
 * Integrates via Google Apps Script (Backend Proxy + JSONP/REST fallback)
 * with single-file identification, revision control, conflict blocking, and restoreFromRawData compatibility.
 */

import {
  BACKUP_FILE_NAME,
  BACKUP_SCHEMA_VERSION,
  EXCLUDED_STORAGE_KEYS,
  LEGACY_BACKUP_FILE_NAME,
  STORAGE_KEYS,
} from './backupRegistry';
import {
  migrateBackupToCurrent,
  type CompleteBackupPayload,
} from './backupMigration';
import {
  generateCompleteBackupSync,
  generateValidatedBackupAsync,
} from './backupSerializer';
import {
  inspectBackupObject,
  type BackupInspectionResult,
  type RestoreExecutionResult,
} from './backupRestoreService';
import { restoreFromRawData } from './backupStorage';
import {
  buildIntegrityCanonicalTarget,
  computeSyncDigest,
  validateBackupPayloadStructure,
} from './backupValidator';
import {
  deduplicateFocusLogs,
  normalizeRestoredPomodoroOnAppOpen,
  type PomodoroActiveState,
  type StudyResumeState,
} from './studyFocusStorage';

export const STORAGE_KEY = 'PETROBRAS_DRIVE_SCRIPT_URL';

// URL oficial da implantação do seu Google Apps Script
export const DEFAULT_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbwwj7FUqYvvMLy0QpaSNp2WO_Vk4wPrfm8rOblGKS-VsL6IssjkKF2Ftux1TUzZXCV4/exec';
export const SCRIPT_URL = DEFAULT_SCRIPT_URL;

export const STORAGE_KEY_DRIVE_ENDPOINT = STORAGE_KEY;
export const STORAGE_KEY_DRIVE_AUTO_SYNC = 'google_drive_auto_sync_v1';
export const STORAGE_KEY_DRIVE_AUTO_PUSH = 'google_drive_auto_push_v1';
export const STORAGE_KEY_DRIVE_VALIDATED = 'google_drive_sync_validated_v1';
export const STORAGE_KEY_DRIVE_LAST_SYNC = 'google_drive_last_sync_date_v1';
export const STORAGE_KEY_DRIVE_FILE_ID = 'google_drive_sync_file_id_v1';
export const STORAGE_KEY_DRIVE_REVISION = 'google_drive_sync_revision_v1';
export const STORAGE_KEY_DRIVE_DEVICE_ID = 'google_drive_sync_device_id_v1';
export const STORAGE_KEY_DRIVE_LAST_OPERATION = 'google_drive_sync_last_operation_v1';
export const STORAGE_KEY_DRIVE_FILE_NAME = 'google_drive_sync_file_name_v1';
export const STORAGE_KEY_DRIVE_FOLDER_NAME = 'google_drive_sync_folder_name_v1';
export const STORAGE_KEY_DRIVE_SAFETY_BACKUP = 'transpetro_pre_drive_sync_safety_backup_v1';

export const GOOGLE_DRIVE_FILE_NAME = LEGACY_BACKUP_FILE_NAME; // 'Petrobras_Enfase_Operacao_Jr.json'
export const GOOGLE_DRIVE_LEGACY_FILE_NAME = BACKUP_FILE_NAME; // 'PLATAFORMA TRANSPETRO.json'
export const GOOGLE_DRIVE_DEFAULT_FILE_PREFIX = 'PLATAFORMA TRANSPETRO';
export const GOOGLE_DRIVE_ALT_FILE_PREFIX = 'Petrobras_Enfase_Operacao_Jr';
export const GOOGLE_DRIVE_ALT_FILE_NAME = BACKUP_FILE_NAME;
export const GOOGLE_DRIVE_ACCOUNT_EMAIL = 'marianzo.cs@gmail.com';
export const GOOGLE_DRIVE_BACKUP_FOLDER = 'BACKUP_PETROBRAS';
export const GOOGLE_DRIVE_LEGACY_BACKUP_FOLDER = 'backups';

export interface DriveOperationMeta {
  operationId: string;
  clientId: string;
  action: 'init' | 'read' | 'save' | 'restore' | 'merge';
  revision: number | null;
  fileId?: string;
  fileName?: string;
  folder?: string;
  timestamp: string;
}

export interface DriveRemoteEnvelope {
  fileId: string | null;
  fileName: string;
  folder: string;
  revision: number | null;
  updated?: string;
  created?: boolean;
  payload: any;
}

export class DriveRevisionConflictError extends Error {
  public readonly code = 'REVISION_CONFLICT';
  public readonly remoteRevision: number | null;
  public readonly expectedRevision: number | null;
  public readonly fileId?: string;
  public readonly fileName?: string;

  constructor(
    message: string,
    details: {
      remoteRevision?: number | null;
      expectedRevision?: number | null;
      fileId?: string;
      fileName?: string;
    } = {}
  ) {
    super(message);
    this.name = 'DriveRevisionConflictError';
    this.remoteRevision =
      typeof details.remoteRevision === 'number' ? details.remoteRevision : null;
    this.expectedRevision =
      typeof details.expectedRevision === 'number' ? details.expectedRevision : null;
    this.fileId = details.fileId;
    this.fileName = details.fileName;
  }
}

let lastRemoteEnvelopeMeta: {
  fileId: string | null;
  fileName: string;
  folder: string;
  revision: number | null;
  updated?: string;
} | null = null;

export function consumeLastRemoteEnvelopeMeta() {
  const current = lastRemoteEnvelopeMeta;
  lastRemoteEnvelopeMeta = null;
  return current;
}

export function validarUrl(url: string): string {
  const valor = url.trim();

  let parsed: URL;

  try {
    parsed = new URL(valor);
  } catch {
    throw new Error('URL inválida.');
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'script.google.com' ||
    !/^\/macros\/s\/[^/]+\/exec\/?$/.test(parsed.pathname)
  ) {
    throw new Error('Informe uma URL válida do Apps Script.');
  }

  return valor.replace(/\/+$/, '');
}

// Recupera a URL salva ou utiliza a URL padrão.
export function getDriveScriptUrl(): string {
  const savedUrl = localStorage.getItem(STORAGE_KEY);

  return savedUrl ? validarUrl(savedUrl) : DEFAULT_SCRIPT_URL;
}

// Salva uma URL personalizada no navegador.
export function saveDriveScriptUrl(url: string): void {
  localStorage.setItem(STORAGE_KEY, validarUrl(url));
}

// Restaura a URL original configurada no código.
export function resetDriveScriptUrl(): void {
  localStorage.removeItem(STORAGE_KEY);
}

// Consulta a URL atualmente utilizada.
export function getCurrentDriveScriptUrl(): string {
  return getDriveScriptUrl();
}

export function normalizeAppsScriptUrl(url: string): string {
  if (!url) return '';
  let cleaned = url.trim();
  cleaned = cleaned.replace(/^["']|["']$/g, '').trim();
  cleaned = cleaned.replace(/[?#].*$/, '');
  cleaned = cleaned.replace(/\/+$/, '');

  if (cleaned.includes('/edit')) {
    cleaned = cleaned.replace(/\/edit.*$/, '/exec');
  } else if (cleaned.includes('/dev')) {
    cleaned = cleaned.replace(/\/dev.*$/, '/exec');
  } else if (cleaned.includes('/macros/s/') && !cleaned.endsWith('/exec')) {
    cleaned = cleaned + '/exec';
  }

  return cleaned;
}

export function getDriveEndpoint(): string {
  try {
    return getDriveScriptUrl();
  } catch {
    return DEFAULT_SCRIPT_URL;
  }
}

export function setDriveEndpoint(url: string): void {
  try {
    const trimmed = url.trim();
    if (!trimmed) {
      resetDriveScriptUrl();
    } else {
      saveDriveScriptUrl(trimmed);
    }
  } catch (err) {
    console.error('Error saving drive endpoint', err);
  }
}

export function getDriveFileId(): string | null {
  try {
    const val = localStorage.getItem(STORAGE_KEY_DRIVE_FILE_ID);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function setDriveFileId(fileId: string | null): void {
  try {
    if (!fileId || !fileId.trim()) {
      localStorage.removeItem(STORAGE_KEY_DRIVE_FILE_ID);
    } else {
      localStorage.setItem(STORAGE_KEY_DRIVE_FILE_ID, fileId.trim());
    }
  } catch (err) {
    console.error('Error saving drive file id', err);
  }
}

export function getDriveRevision(): number | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DRIVE_REVISION);
    if (raw === null || raw === '') return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function setDriveRevision(revision: number | null): void {
  try {
    if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
      localStorage.removeItem(STORAGE_KEY_DRIVE_REVISION);
    } else {
      localStorage.setItem(STORAGE_KEY_DRIVE_REVISION, String(revision));
    }
  } catch (err) {
    console.error('Error saving drive revision', err);
  }
}

export function getDriveFileNameMeta(): string {
  try {
    const val = localStorage.getItem(STORAGE_KEY_DRIVE_FILE_NAME);
    return val && val.trim() ? val.trim() : GOOGLE_DRIVE_FILE_NAME;
  } catch {
    return GOOGLE_DRIVE_FILE_NAME;
  }
}

export function setDriveFileNameMeta(fileName: string | null): void {
  try {
    if (!fileName || !fileName.trim()) {
      localStorage.removeItem(STORAGE_KEY_DRIVE_FILE_NAME);
    } else {
      localStorage.setItem(STORAGE_KEY_DRIVE_FILE_NAME, fileName.trim());
    }
  } catch {
    // ignore
  }
}

export function getDriveFolderNameMeta(): string {
  try {
    const val = localStorage.getItem(STORAGE_KEY_DRIVE_FOLDER_NAME);
    return val && val.trim() ? val.trim() : GOOGLE_DRIVE_BACKUP_FOLDER;
  } catch {
    return GOOGLE_DRIVE_BACKUP_FOLDER;
  }
}

export function setDriveFolderNameMeta(folderName: string | null): void {
  try {
    if (!folderName || !folderName.trim()) {
      localStorage.removeItem(STORAGE_KEY_DRIVE_FOLDER_NAME);
    } else {
      localStorage.setItem(STORAGE_KEY_DRIVE_FOLDER_NAME, folderName.trim());
    }
  } catch {
    // ignore
  }
}

export function getOrCreateDriveDeviceId(): string {
  try {
    const existing = localStorage.getItem(STORAGE_KEY_DRIVE_DEVICE_ID);
    if (existing && existing.trim()) return existing.trim();
    const created =
      'petrobras-op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    localStorage.setItem(STORAGE_KEY_DRIVE_DEVICE_ID, created);
    return created;
  } catch {
    return 'petrobras-op-local';
  }
}

export function createDriveOperationId(): string {
  return 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

export function getLastDriveOperation(): DriveOperationMeta | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DRIVE_LAST_OPERATION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function setLastDriveOperation(meta: DriveOperationMeta | null): void {
  try {
    if (!meta) {
      localStorage.removeItem(STORAGE_KEY_DRIVE_LAST_OPERATION);
    } else {
      localStorage.setItem(STORAGE_KEY_DRIVE_LAST_OPERATION, JSON.stringify(meta));
    }
  } catch {
    // ignore
  }
}

export function getDriveAutoSync(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY_DRIVE_AUTO_SYNC) === 'true';
  } catch {
    return false;
  }
}

export function setDriveAutoSync(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY_DRIVE_AUTO_SYNC, enabled ? 'true' : 'false');
  } catch (err) {
    console.error('Error saving auto-sync preference', err);
  }
}

export function getDriveAutoPush(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY_DRIVE_AUTO_PUSH) === 'true';
  } catch {
    return false;
  }
}

export function setDriveAutoPush(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY_DRIVE_AUTO_PUSH, enabled ? 'true' : 'false');
  } catch (err) {
    console.error('Error saving auto-push preference', err);
  }
}

export function getDriveSyncValidated(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY_DRIVE_VALIDATED) === 'true';
  } catch {
    return false;
  }
}

export function setDriveSyncValidated(valid: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY_DRIVE_VALIDATED, valid ? 'true' : 'false');
  } catch (err) {
    console.error('Error saving sync validated state', err);
  }
}

export function getLastDriveSyncDate(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY_DRIVE_LAST_SYNC);
  } catch {
    return null;
  }
}

export function setLastDriveSyncDate(dateStr: string): void {
  try {
    localStorage.setItem(STORAGE_KEY_DRIVE_LAST_SYNC, dateStr);
  } catch (err) {
    console.error('Error saving last sync date', err);
  }
}

export function savePreSyncSafetyBackup(): void {
  try {
    const current = generateCompleteBackupSync().payload;
    localStorage.setItem(STORAGE_KEY_DRIVE_SAFETY_BACKUP, JSON.stringify(current));
  } catch (err) {
    console.error('Error saving safety backup', err);
  }
}

export function getPreSyncSafetyBackup(): CompleteBackupPayload | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DRIVE_SAFETY_BACKUP);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch (err) {
    console.error('Error loading safety backup', err);
  }
  return null;
}

export function restorePreSyncSafetyBackup(): { success: boolean; message: string } {
  try {
    const backup = getPreSyncSafetyBackup();
    if (!backup) {
      return { success: false, message: 'Nenhum backup de segurança anterior encontrado.' };
    }
    const res = restoreFromRawData(backup);
    if (res.success) {
      localStorage.removeItem(STORAGE_KEY_DRIVE_SAFETY_BACKUP);
    }
    return res;
  } catch (e: any) {
    return {
      success: false,
      message: `Erro ao restaurar backup pré-sincronização: ${e?.message || 'Erro'}`,
    };
  }
}

/**
 * Mesclagem segura anti-perda entre snapshot local v2.3 e remoto (v2.2 ou v2.3).
 */
export function mergeTranspetroBackupData(
  localRaw: CompleteBackupPayload,
  remoteInput: any
): CompleteBackupPayload {
  const local = migrateBackupToCurrent(localRaw).payload;
  const remote = migrateBackupToCurrent(remoteInput || {}).payload;
  const localData = local.data;
  const remoteData = remote.data;

  // 1. Completed Days union
  const mergedDays = Array.from(
    new Set([...(localData.completedDays || []), ...(remoteData.completedDays || [])])
  ).filter((d) => typeof d === 'string' && d.trim().length > 0);

  // 2. Completed Blocks union
  const mergedBlocks = Array.from(
    new Set([...(localData.completedBlocks || []), ...(remoteData.completedBlocks || [])])
  ).filter((b) => typeof b === 'string' && b.trim().length > 0);

  // 3. Error Notebook deduplication (preserva remotos + edits locais)
  const errorMap = new Map<string, any>();
  (remoteData.errorNotebook || []).forEach((item) => {
    if (!item) return;
    const key = String(item.id || item.timestamp || item.enunciado || item.subtopico || JSON.stringify(item));
    errorMap.set(key, item);
  });
  (localData.errorNotebook || []).forEach((item) => {
    if (!item) return;
    const key = String(item.id || item.timestamp || item.enunciado || item.subtopico || JSON.stringify(item));
    errorMap.set(key, item);
  });
  const mergedErrorNotebook = Array.from(errorMap.values());

  // 4. Vertical Syllabus Progress merge
  const localVertical = localData.verticalSyllabusProgress || {};
  const remoteVertical = remoteData.verticalSyllabusProgress || {};
  const allVerticalKeys = new Set([
    ...Object.keys(localVertical),
    ...Object.keys(remoteVertical),
  ]);
  const mergedVerticalProgress: Record<string, any> = {};

  allVerticalKeys.forEach((key) => {
    const lVal = localVertical[key];
    const rVal = remoteVertical[key];
    if (!lVal) mergedVerticalProgress[key] = rVal;
    else if (!rVal) mergedVerticalProgress[key] = lVal;
    else if (typeof lVal === 'object' && typeof rVal === 'object') {
      mergedVerticalProgress[key] = {
        ...rVal,
        ...lVal,
        teoria: Boolean(lVal.teoria || rVal.teoria),
        questoes: Boolean(lVal.questoes || rVal.questoes),
        revisao: Boolean(lVal.revisao || rVal.revisao),
        revisado: Boolean(lVal.revisado || rVal.revisado),
        estudado: Boolean(lVal.estudado || rVal.estudado),
        questoesFeitas: Math.max(Number(lVal.questoesFeitas) || 0, Number(rVal.questoesFeitas) || 0),
        questoesAcertos: Math.max(Number(lVal.questoesAcertos) || 0, Number(rVal.questoesAcertos) || 0),
        acertos: Math.max(Number(lVal.acertos) || 0, Number(rVal.acertos) || 0),
        erros: Math.max(Number(lVal.erros) || 0, Number(rVal.erros) || 0),
      };
    } else {
      mergedVerticalProgress[key] = lVal || rVal;
    }
  });

  // 5. Custom Materials (preserva mapas mentais de ambos por ID)
  const localMaterials = localData.customMaterials || {};
  const remoteMaterials = remoteData.customMaterials || {};
  const allMatKeys = new Set([...Object.keys(localMaterials), ...Object.keys(remoteMaterials)]);
  const mergedCustomMaterials: Record<string, any> = {};

  allMatKeys.forEach((secId) => {
    const lSec = localMaterials[secId];
    const rSec = remoteMaterials[secId];
    if (!lSec) {
      mergedCustomMaterials[secId] = rSec;
      return;
    }
    if (!rSec) {
      mergedCustomMaterials[secId] = lSec;
      return;
    }
    const mapById = new Map<string, any>();
    (Array.isArray(rSec.mindMaps) ? rSec.mindMaps : []).forEach((m: any) => {
      if (m?.id) mapById.set(String(m.id), m);
    });
    (Array.isArray(lSec.mindMaps) ? lSec.mindMaps : []).forEach((m: any) => {
      if (m?.id) mapById.set(String(m.id), m);
    });
    mergedCustomMaterials[secId] = {
      ...rSec,
      ...lSec,
      notes: lSec.notes && String(lSec.notes).trim() ? lSec.notes : rSec.notes || '',
      mindMaps: Array.from(mapById.values()),
    };
  });

  // 6. Material Links
  const linkMap = new Map<string, any>();
  (remoteData.materialLinks || []).forEach((link) => {
    if (!link) return;
    const key = String(link.url || link.id || link.titulo || JSON.stringify(link));
    linkMap.set(key, link);
  });
  (localData.materialLinks || []).forEach((link) => {
    if (!link) return;
    const key = String(link.url || link.id || link.titulo || JSON.stringify(link));
    linkMap.set(key, link);
  });
  const mergedMaterialLinks = Array.from(linkMap.values());

  // 7. Schedule Day Notes
  const mergedNotes: Record<string, string> = { ...(remoteData.scheduleDayNotes || {}) };
  Object.entries(localData.scheduleDayNotes || {}).forEach(([dayId, noteText]) => {
    if (noteText && String(noteText).trim()) {
      mergedNotes[dayId] = noteText;
    }
  });

  // 8. Banca Notes
  const mergedBancaNotes = {
    ...(remoteData.bancaNotes || {}),
    ...(localData.bancaNotes || {}),
  };

  // 9. Focus Logs
  const mergedFocusLogs = deduplicateFocusLogs([
    ...(remoteData.pomodoroFocusLogs || []),
    ...(localData.pomodoroFocusLogs || []),
  ]);

  // 10. Study Resume State
  const localResume = localData.studyResumeState as StudyResumeState | null | undefined;
  const remoteResume = remoteData.studyResumeState as StudyResumeState | null | undefined;
  let mergedResumeState: StudyResumeState | null = localResume || remoteResume || null;
  if (localResume && remoteResume) {
    mergedResumeState =
      (Number(localResume.updatedAt) || 0) >= (Number(remoteResume.updatedAt) || 0)
        ? localResume
        : remoteResume;
  }

  // 11. Pomodoro Active State
  const localActive = normalizeRestoredPomodoroOnAppOpen(
    (localData.pomodoroActiveState as PomodoroActiveState | null | undefined) || null
  );
  const remoteActive = normalizeRestoredPomodoroOnAppOpen(
    (remoteData.pomodoroActiveState as PomodoroActiveState | null | undefined) || null
  );
  let mergedActiveState: PomodoroActiveState | null = localActive || remoteActive || null;
  if (localActive && remoteActive) {
    mergedActiveState =
      (Number(localActive.lastCheckpointAt) || 0) >= (Number(remoteActive.lastCheckpointAt) || 0)
        ? localActive
        : remoteActive;
  }

  // 12. Calendar Selected Date
  const mergedCalendarSelectedDate =
    typeof localData.calendarSelectedDate === 'string' && localData.calendarSelectedDate.trim()
      ? localData.calendarSelectedDate
      : typeof remoteData.calendarSelectedDate === 'string' && remoteData.calendarSelectedDate.trim()
      ? remoteData.calendarSelectedDate
      : undefined;

  // 13. Mesclar mapa completo de localStorage
  const mergedLocalStorage: Record<string, unknown> = {
    ...(remoteData.localStorage || {}),
    ...(localData.localStorage || {}),
    [STORAGE_KEYS.VERTICAL_SYLLABUS]: mergedVerticalProgress,
    [STORAGE_KEYS.ERROR_NOTEBOOK]: mergedErrorNotebook,
    [STORAGE_KEYS.CUSTOM_MATERIALS]: mergedCustomMaterials,
    [STORAGE_KEYS.MATERIAL_LINKS]: mergedMaterialLinks,
    [STORAGE_KEYS.SCHEDULE_DAY_NOTES]: mergedNotes,
    [STORAGE_KEYS.FOCUS_LOGS]: mergedFocusLogs,
  };

  if (mergedActiveState) {
    mergedLocalStorage[STORAGE_KEYS.POMODORO_ACTIVE_STATE] = mergedActiveState;
  } else {
    delete mergedLocalStorage[STORAGE_KEYS.POMODORO_ACTIVE_STATE];
  }
  if (mergedResumeState) {
    mergedLocalStorage[STORAGE_KEYS.STUDY_RESUME_STATE] = mergedResumeState;
  }
  if (mergedCalendarSelectedDate) {
    mergedLocalStorage[STORAGE_KEYS.CALENDAR_SELECTED_DATE] = mergedCalendarSelectedDate;
  }
  if (mergedDays.length > 0) {
    mergedLocalStorage[STORAGE_KEYS.COMPLETED_DAYS] = mergedDays;
  }
  if (mergedBlocks.length > 0) {
    mergedLocalStorage[STORAGE_KEYS.COMPLETED_BLOCKS] = mergedBlocks;
  }
  if (Object.keys(mergedBancaNotes).length > 0) {
    mergedLocalStorage[STORAGE_KEYS.BANCA_NOTES] = mergedBancaNotes;
  }

  EXCLUDED_STORAGE_KEYS.forEach((k) => {
    delete mergedLocalStorage[k];
  });

  const mergedOther = {
    ...(remoteData.otherStorageKeys || {}),
    ...(localData.otherStorageKeys || {}),
  };
  EXCLUDED_STORAGE_KEYS.forEach((k) => {
    delete mergedOther[k];
  });

  const mergedUnknownFields = {
    ...(remoteData.unknownFields || {}),
    ...(localData.unknownFields || {}),
  };

  const now = new Date();
  const mergedPayload: CompleteBackupPayload = {
    version: BACKUP_SCHEMA_VERSION,
    app: local.app,
    exportTimestamp: now.toISOString(),
    exportDateFormatted: now.toLocaleString('pt-BR'),
    metadata: {
      ...local.metadata,
      backupVersion: BACKUP_SCHEMA_VERSION,
      createdAt: now.toISOString(),
      createdAtFormatted: now.toLocaleString('pt-BR'),
      complete: true,
    },
    manifest: {
      ...local.manifest,
      exportedKeys: Object.keys(mergedLocalStorage),
    },
    data: {
      localStorage: mergedLocalStorage,
      sessionStorage: {},
      indexedDB: {},
      modules: {
        ...(remoteData.modules || {}),
        ...(localData.modules || {}),
        edital_verticalizado: mergedVerticalProgress,
        caderno_erros: mergedErrorNotebook,
        material_estudo_custom: mergedCustomMaterials,
        material_links: mergedMaterialLinks,
        cronograma_notas: mergedNotes,
        foco_logs: mergedFocusLogs,
        pomodoro_ativo: mergedActiveState,
        retomada_estudo: mergedResumeState,
      },
      settings: {
        ...(remoteData.settings || {}),
        ...(localData.settings || {}),
      },
      legacy: {
        completedDays: mergedDays,
        completedBlocks: mergedBlocks,
        bancaNotes: mergedBancaNotes,
      },
      ...(Object.keys(mergedUnknownFields).length > 0
        ? { unknownFields: mergedUnknownFields }
        : {}),
      completedDays: mergedDays,
      completedBlocks: mergedBlocks,
      errorNotebook: mergedErrorNotebook,
      verticalSyllabusProgress: mergedVerticalProgress,
      customMaterials: mergedCustomMaterials,
      materialLinks: mergedMaterialLinks,
      scheduleDayNotes: mergedNotes,
      bancaNotes: mergedBancaNotes,
      pomodoroFocusLogs: mergedFocusLogs,
      pomodoroActiveState: mergedActiveState,
      studyResumeState: mergedResumeState,
      calendarSelectedDate: mergedCalendarSelectedDate,
      otherStorageKeys: mergedOther,
    },
  };

  const report = validateBackupPayloadStructure(mergedPayload);
  mergedPayload.metadata.complete = report.complete;
  mergedPayload.manifest.recordCounts = report.recordCountsByModule;
  mergedPayload.manifest.totalRecords = report.totalRecords;
  mergedPayload.manifest.validation = {
    valid: report.valid,
    complete: report.complete,
    warnings: report.warnings,
    errors: report.errors,
  };
  const canonical = buildIntegrityCanonicalTarget(mergedPayload);
  const digest = computeSyncDigest(canonical);
  mergedPayload.integrity = {
    algorithm: 'SHA-256',
    sha256: `fnv-${digest}`,
    syncDigest: digest,
  };

  return mergedPayload;
}

function shouldAttemptServerProxy(options?: { preferProxy?: boolean }): boolean {
  if (typeof options?.preferProxy === 'boolean') return options.preferProxy;
  return typeof document !== 'undefined';
}

export async function checkDriveProxyStatus(): Promise<{
  proxyAvailable: boolean;
  secretConfigured: boolean;
}> {
  if (typeof document === 'undefined') {
    return { proxyAvailable: false, secretConfigured: false };
  }
  try {
    const resp = await fetch('/api/drive-sync/status', { cache: 'no-store' });
    if (!resp.ok || resp.headers.get('x-petrobras-drive-proxy') !== '1') {
      return { proxyAvailable: false, secretConfigured: false };
    }
    const data = await resp.json();
    return {
      proxyAvailable: Boolean(data?.proxyAvailable),
      secretConfigured: Boolean(data?.secretConfigured),
    };
  } catch {
    return { proxyAvailable: false, secretConfigured: false };
  }
}

async function tryProxyRequest(body: Record<string, unknown>): Promise<{
  handled: boolean;
  status: number;
  data: any;
}> {
  try {
    const resp = await fetch('/api/drive-sync/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const isProxy = resp.headers?.get?.('x-petrobras-drive-proxy') === '1';
    if (!isProxy && resp.status === 404) {
      return { handled: false, status: 404, data: null };
    }

    const rawText = await resp.text();
    let parsed: any = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = {
        success: false,
        code: 'INVALID_PROXY_RESPONSE',
        error: 'Resposta inválida do servidor de sincronização.',
      };
    }
    return { handled: true, status: resp.status, data: parsed };
  } catch {
    return { handled: false, status: 0, data: null };
  }
}

function throwForRemoteFailure(status: number, data: any, fallbackMessage: string): never {
  if (status === 409 || data?.code === 'REVISION_CONFLICT') {
    throw new DriveRevisionConflictError(
      data?.error ||
        `Conflito de revisão: o arquivo no Google Drive está na revisão ${
          data?.remoteRevision ?? 'mais recente'
        }, enquanto este dispositivo esperava revisão ${
          data?.expectedRevision ?? 'desconhecida'
        }. Restaure ou mescle do Drive antes de salvar.`,
      {
        remoteRevision:
          typeof data?.remoteRevision === 'number' ? data.remoteRevision : null,
        expectedRevision:
          typeof data?.expectedRevision === 'number' ? data.expectedRevision : null,
        fileId: typeof data?.fileId === 'string' ? data.fileId : undefined,
        fileName: typeof data?.fileName === 'string' ? data.fileName : undefined,
      }
    );
  }
  const err: any = new Error(data?.error || fallbackMessage);
  if (data?.code) err.code = data.code;
  err.status = status;
  throw err;
}

function extractDriveEnvelope(rawResponse: any): DriveRemoteEnvelope {
  if (!rawResponse || typeof rawResponse !== 'object') {
    throw new Error('O JSON recebido do Google Drive é inválido.');
  }
  if (rawResponse.error || rawResponse.success === false) {
    throw new Error(rawResponse.error || 'Falha ao consultar arquivo no Google Drive.');
  }

  if (rawResponse.__driveEnvelope) {
    return {
      fileId:
        typeof rawResponse.fileId === 'string' && rawResponse.fileId.trim()
          ? rawResponse.fileId.trim()
          : null,
      fileName:
        typeof rawResponse.fileName === 'string' && rawResponse.fileName.trim()
          ? rawResponse.fileName.trim()
          : GOOGLE_DRIVE_FILE_NAME,
      folder:
        typeof rawResponse.folder === 'string' && rawResponse.folder.trim()
          ? rawResponse.folder.trim()
          : GOOGLE_DRIVE_BACKUP_FOLDER,
      revision:
        typeof rawResponse.revision === 'number' && Number.isInteger(rawResponse.revision)
          ? rawResponse.revision
          : null,
      updated: typeof rawResponse.updated === 'string' ? rawResponse.updated : undefined,
      created: Boolean(rawResponse.created),
      payload: rawResponse.payload ?? null,
    };
  }

  return {
    fileId: getDriveFileId(),
    fileName: getDriveFileNameMeta(),
    folder: getDriveFolderNameMeta(),
    revision: getDriveRevision(),
    payload: rawResponse,
  };
}

function fetchViaJsonpInternal(
  normalizedUrl: string,
  action: 'init' | 'read',
  onStatusChange?: (statusText: string) => void
): Promise<any> {
  return new Promise((resolve, reject) => {
    let scriptAtual: HTMLScriptElement | null = null;
    let timeoutAtual: any = null;
    let callbackAtual: string | null = null;

    const limpar = () => {
      if (timeoutAtual) clearTimeout(timeoutAtual);
      if (scriptAtual && scriptAtual.parentNode) {
        scriptAtual.parentNode.removeChild(scriptAtual);
      }
      if (callbackAtual && (window as any)[callbackAtual]) {
        delete (window as any)[callbackAtual];
      }
      scriptAtual = null;
      callbackAtual = null;
    };

    callbackAtual = 'receberDrive_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    const nomeCallback = callbackAtual;
    const script = document.createElement('script');
    scriptAtual = script;

    (window as any)[nomeCallback] = (resposta: any) => {
      limpar();
      resolve(resposta);
    };

    script.onerror = () => {
      limpar();
      const msg = 'Falha no acesso. Confira a URL e as permissões.';
      if (onStatusChange) onStatusChange(msg);
      const err: any = new Error(msg);
      err.normalizedUrl = normalizedUrl;
      err.isPermissionOrUrlError = true;
      reject(err);
    };

    timeoutAtual = setTimeout(() => {
      limpar();
      const msg =
        'Tempo esgotado ao contatar Google Apps Script. Verifique sua conexão e tente novamente.';
      if (onStatusChange) onStatusChange(msg);
      reject(new Error(msg));
    }, 16000);

    const knownFileId = getDriveFileId();
    const separador = normalizedUrl.includes('?') ? '&' : '?';
    script.src =
      normalizedUrl +
      separador +
      'callback=' +
      encodeURIComponent(nomeCallback) +
      '&action=' +
      encodeURIComponent(action) +
      '&fileName=' +
      encodeURIComponent(GOOGLE_DRIVE_FILE_NAME) +
      '&folderName=' +
      encodeURIComponent(GOOGLE_DRIVE_BACKUP_FOLDER) +
      '&envelope=1' +
      (knownFileId ? '&fileId=' + encodeURIComponent(knownFileId) : '') +
      '&_=' +
      Date.now();

    document.head.appendChild(script);
  });
}

async function fetchActionRaw(
  normalizedUrl: string,
  action: 'init' | 'read',
  onStatusChange?: (statusText: string) => void,
  options?: { preferProxy?: boolean }
): Promise<any> {
  const knownFileId = getDriveFileId();
  const operationId = createDriveOperationId();
  const clientId = getOrCreateDriveDeviceId();

  if (shouldAttemptServerProxy(options)) {
    const proxyRes = await tryProxyRequest({
      action,
      endpoint: normalizedUrl,
      fileId: knownFileId,
      fileName: GOOGLE_DRIVE_FILE_NAME,
      folderName: GOOGLE_DRIVE_BACKUP_FOLDER,
      operationId,
      clientId,
    });

    if (proxyRes.handled) {
      if (proxyRes.status >= 400 || proxyRes.data?.error || proxyRes.data?.success === false) {
        throwForRemoteFailure(
          proxyRes.status,
          proxyRes.data,
          'Falha ao consultar arquivo no Google Drive.'
        );
      }
      return proxyRes.data;
    }
  }

  // Fallback in browser without backend proxy: JSONP
  if (typeof document !== 'undefined') {
    return fetchViaJsonpInternal(normalizedUrl, action, onStatusChange);
  }

  // Node / unit-test fallback via fetch GET
  const target = new URL(normalizedUrl);
  target.searchParams.set('action', action);
  target.searchParams.set('envelope', '1');
  target.searchParams.set('fileName', GOOGLE_DRIVE_FILE_NAME);
  target.searchParams.set('folderName', GOOGLE_DRIVE_BACKUP_FOLDER);
  if (knownFileId) target.searchParams.set('fileId', knownFileId);
  target.searchParams.set('operationId', operationId);
  target.searchParams.set('clientId', clientId);
  target.searchParams.set('_', String(Date.now()));

  const resp = await fetch(target.toString(), { method: 'GET' });
  if (!resp.ok) {
    throw new Error(`Falha ao consultar Google Apps Script (HTTP ${resp.status}).`);
  }
  const rawText = await resp.text();
  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(
      'O Apps Script retornou uma resposta não-JSON. Confira as permissões da implantação.'
    );
  }
  if (parsed?.error || parsed?.success === false) {
    throwForRemoteFailure(resp.status, parsed, 'Falha ao consultar Google Drive.');
  }
  return parsed;
}

/**
 * Inicializa / localiza o arquivo único no Google Drive (BACKUP_PETROBRAS/Petrobras_Enfase_Operacao_Jr.json)
 */
export async function initGoogleDriveBackup(
  endpoint: string = getDriveEndpoint(),
  onStatusChange?: (statusText: string) => void,
  options?: { preferProxy?: boolean }
): Promise<DriveRemoteEnvelope> {
  const normalized = normalizeAppsScriptUrl(endpoint || DEFAULT_SCRIPT_URL);
  if (!normalized || !normalized.startsWith('https://script.google.com/')) {
    const err = 'Configure a URL do Apps Script (deve iniciar com https://script.google.com/).';
    onStatusChange?.(err);
    throw new Error(err);
  }

  onStatusChange?.(
    `Localizando "${GOOGLE_DRIVE_BACKUP_FOLDER}/${GOOGLE_DRIVE_FILE_NAME}" no Google Drive...`
  );

  const raw = await fetchActionRaw(normalized, 'init', onStatusChange, options);
  const envelope = extractDriveEnvelope(raw);

  if (envelope.fileId) {
    setDriveFileId(envelope.fileId);
  }
  setDriveFileNameMeta(envelope.fileName);
  setDriveFolderNameMeta(envelope.folder);
  if (envelope.revision !== null) {
    setDriveRevision(envelope.revision);
  }

  setLastDriveOperation({
    operationId: createDriveOperationId(),
    clientId: getOrCreateDriveDeviceId(),
    action: 'init',
    revision: envelope.revision,
    fileId: envelope.fileId || undefined,
    fileName: envelope.fileName,
    folder: envelope.folder,
    timestamp: new Date().toLocaleString('pt-BR'),
  });

  onStatusChange?.(
    envelope.created
      ? `Arquivo "${envelope.folder}/${envelope.fileName}" criado no Drive (Revisão ${envelope.revision ?? 0}).`
      : `Arquivo "${envelope.folder}/${envelope.fileName}" localizado (Revisão ${envelope.revision ?? 0}).`
  );

  return envelope;
}

/**
 * Consulta o JSON remoto no Google Drive sem alterar dados locais.
 */
export async function readGoogleDriveBackup(
  endpoint: string = getDriveEndpoint(),
  onStatusChange?: (statusText: string) => void,
  options?: { preferProxy?: boolean }
): Promise<DriveRemoteEnvelope> {
  const normalized = normalizeAppsScriptUrl(endpoint || DEFAULT_SCRIPT_URL);
  if (!normalized || !normalized.startsWith('https://script.google.com/')) {
    const err = 'Configure a URL do Apps Script (deve iniciar com https://script.google.com/).';
    onStatusChange?.(err);
    throw new Error(err);
  }

  onStatusChange?.('Consultando JSON no Google Drive...');
  const raw = await fetchActionRaw(normalized, 'read', onStatusChange, options);
  const envelope = extractDriveEnvelope(raw);

  if (envelope.fileId) {
    setDriveFileId(envelope.fileId);
  }
  setDriveFileNameMeta(envelope.fileName);
  setDriveFolderNameMeta(envelope.folder);

  setLastDriveOperation({
    operationId: createDriveOperationId(),
    clientId: getOrCreateDriveDeviceId(),
    action: 'read',
    revision: envelope.revision,
    fileId: envelope.fileId || undefined,
    fileName: envelope.fileName,
    folder: envelope.folder,
    timestamp: new Date().toLocaleString('pt-BR'),
  });

  onStatusChange?.(
    `Arquivo "${envelope.fileName}" consultado${
      envelope.revision !== null ? ` (Revisão ${envelope.revision})` : ''
    }.`
  );

  return envelope;
}

/**
 * Consulta e dispara evento de integração (compatibilidade com fluxo drive-json-loaded e auto-sync).
 */
export async function fetchGoogleDriveDataViaJsonp(
  endpoint: string = getDriveEndpoint(),
  onStatusChange?: (statusText: string) => void,
  options?: { preferProxy?: boolean }
): Promise<any> {
  const normalized = normalizeAppsScriptUrl(endpoint || DEFAULT_SCRIPT_URL);

  if (!normalized || !normalized.startsWith('https://script.google.com/')) {
    const err = 'Configure a URL do Apps Script (deve iniciar com https://script.google.com/).';
    if (onStatusChange) onStatusChange(err);
    throw new Error(err);
  }

  if (endpoint && normalized !== endpoint && localStorage.getItem(STORAGE_KEY_DRIVE_ENDPOINT)) {
    setDriveEndpoint(normalized);
  }

  if (onStatusChange) onStatusChange('Buscando dados no Google Drive...');

  const envelope = await readGoogleDriveBackup(normalized, onStatusChange, options);
  const dados = envelope.payload;

  if (!dados || typeof dados !== 'object') {
    const msg = 'O JSON recebido do Google Drive é inválido ou vazio.';
    if (onStatusChange) onStatusChange(msg);
    throw new Error(msg);
  }

  lastRemoteEnvelopeMeta = {
    fileId: envelope.fileId,
    fileName: envelope.fileName,
    folder: envelope.folder,
    revision: envelope.revision,
    updated: envelope.updated,
  };

  if (onStatusChange) onStatusChange('Dados recebidos. Validando e integrando...');

  try {
    window.dispatchEvent(
      new CustomEvent('drive-json-loaded', {
        detail: dados,
      })
    );
  } catch (err) {
    console.error('Error dispatching drive-json-loaded', err);
  }

  if (onStatusChange) {
    onStatusChange('Dados recebidos com sucesso!');
  }

  return dados;
}

export function buildDevicePairingLink(baseUrl: string, endpoint: string): string {
  const cleanBase = (baseUrl || '').trim().replace(/\/+$/, '');
  const normalizedEndpoint = normalizeAppsScriptUrl(endpoint);
  if (!cleanBase || !normalizedEndpoint) return '';
  return `${cleanBase}?driveEndpoint=${encodeURIComponent(normalizedEndpoint)}`;
}

/**
 * Salvar: Aplicativo -> Google Drive (coleta integral validada SHA-256 + controle de revisão).
 */
export async function pushBackupToGoogleDrive(
  endpoint: string = getDriveEndpoint(),
  onStatusChange?: (statusText: string) => void,
  options?: {
    allowCreateIfMissing?: boolean;
    expectedRevision?: number | null;
    preferProxy?: boolean;
  }
): Promise<{
  success: boolean;
  message: string;
  fileId?: string;
  fileName: string;
  folder: string;
  revision: number | null;
  operationId: string;
}> {
  const normalized = normalizeAppsScriptUrl(endpoint || DEFAULT_SCRIPT_URL);
  if (!normalized || !normalized.startsWith('https://script.google.com/')) {
    const errMsg = 'Configure a URL do Apps Script (deve iniciar com https://script.google.com/).';
    onStatusChange?.(errMsg);
    throw new Error(errMsg);
  }

  if (endpoint && normalized !== endpoint && localStorage.getItem(STORAGE_KEY_DRIVE_ENDPOINT)) {
    setDriveEndpoint(normalized);
  }

  onStatusChange?.('Coletando todos os módulos e validando integridade (SHA-256)...');
  const validatedBundle = await generateValidatedBackupAsync();

  const knownFileId = getDriveFileId();
  const expectedRevision =
    options?.expectedRevision !== undefined ? options.expectedRevision : getDriveRevision();
  const operationId = createDriveOperationId();
  const clientId = getOrCreateDriveDeviceId();

  const requestEnvelope = {
    __driveWriteRequest: true,
    action: 'save',
    targetFileId: knownFileId,
    expectedFileName: GOOGLE_DRIVE_FILE_NAME,
    expectedFolder: GOOGLE_DRIVE_BACKUP_FOLDER,
    expectedRevision,
    operationId,
    clientId,
    allowCreateIfMissing: options?.allowCreateIfMissing ?? !knownFileId,
    payload: validatedBundle.payload,
  };

  onStatusChange?.('Enviando backup completo para o Google Drive...');

  let status = 200;
  let data: any;

  if (shouldAttemptServerProxy(options)) {
    const proxyRes = await tryProxyRequest({
      action: 'save',
      endpoint: normalized,
      fileId: knownFileId,
      fileName: GOOGLE_DRIVE_FILE_NAME,
      folderName: GOOGLE_DRIVE_BACKUP_FOLDER,
      expectedRevision,
      operationId,
      clientId,
      allowCreateIfMissing: requestEnvelope.allowCreateIfMissing,
      payload: validatedBundle.payload,
    });

    if (proxyRes.handled) {
      status = proxyRes.status;
      data = proxyRes.data;
    }
  }

  if (data === undefined) {
    const response = await fetch(normalized, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(requestEnvelope),
    });

    status = response.status;
    const rawText = await response.text();

    if (!response.ok && status !== 409) {
      throw new Error(
        `Falha ao enviar dados (${response.status}). Confira a implantação do Apps Script.`
      );
    }

    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(
        'O Apps Script retornou uma resposta inesperada (não-JSON). Verifique se a implantação está publicada para "Qualquer pessoa" e utilizando o Código.gs atualizado.'
      );
    }
  }

  if (status === 409 || data?.code === 'REVISION_CONFLICT') {
    throwForRemoteFailure(409, data, 'Conflito de revisão detectado.');
  }

  if (!data || data.success !== true) {
    throwForRemoteFailure(
      status,
      data,
      'O Google Apps Script recusou ou falhou ao gravar o arquivo no Google Drive.'
    );
  }

  const resolvedFileId =
    typeof data.fileId === 'string' && data.fileId.trim()
      ? data.fileId.trim()
      : knownFileId || undefined;
  if (resolvedFileId) {
    setDriveFileId(resolvedFileId);
  }

  const resolvedFileName =
    typeof data.fileName === 'string' && data.fileName.trim()
      ? data.fileName.trim()
      : GOOGLE_DRIVE_FILE_NAME;
  const resolvedFolder =
    typeof data.folder === 'string' && data.folder.trim()
      ? data.folder.trim()
      : GOOGLE_DRIVE_BACKUP_FOLDER;

  const nextRevision =
    typeof data.revision === 'number' && Number.isInteger(data.revision) && data.revision >= 0
      ? data.revision
      : (expectedRevision ?? 0) + 1;

  setDriveFileNameMeta(resolvedFileName);
  setDriveFolderNameMeta(resolvedFolder);
  setDriveRevision(nextRevision);
  setDriveSyncValidated(true);
  const nowFormatted = new Date().toLocaleString('pt-BR');
  setLastDriveSyncDate(nowFormatted);
  setLastDriveOperation({
    operationId: typeof data.operationId === 'string' ? data.operationId : operationId,
    clientId,
    action: 'save',
    revision: nextRevision,
    fileId: resolvedFileId,
    fileName: resolvedFileName,
    folder: resolvedFolder,
    timestamp: nowFormatted,
  });

  const message =
    data.message ||
    `Arquivo "${resolvedFolder}/${resolvedFileName}" atualizado no Google Drive (Revisão ${nextRevision})!`;

  onStatusChange?.(message);

  return {
    success: true,
    message,
    fileId: resolvedFileId,
    fileName: resolvedFileName,
    folder: resolvedFolder,
    revision: nextRevision,
    operationId: typeof data.operationId === 'string' ? data.operationId : operationId,
  };
}

/**
 * Restaurar: Google Drive -> Aplicativo
 * Valida o JSON remoto e restaura usando estritamente restoreFromRawData (backupStorage.ts).
 */
export async function restoreBackupFromGoogleDrive(
  endpoint: string = getDriveEndpoint(),
  onStatusChange?: (statusText: string) => void,
  options?: {
    mode?: 'restore' | 'merge';
    preferProxy?: boolean;
  }
): Promise<{
  success: boolean;
  message: string;
  fileId: string | null;
  fileName: string;
  folder: string;
  revision: number | null;
  inspection: BackupInspectionResult;
  restoreResult: RestoreExecutionResult;
}> {
  const mode = options?.mode || 'restore';
  const envelope = await readGoogleDriveBackup(endpoint, onStatusChange, {
    preferProxy: options?.preferProxy,
  });

  if (!envelope.payload || typeof envelope.payload !== 'object') {
    throw new Error(
      `O arquivo "${envelope.fileName}" no Google Drive está vazio ou ainda não possui backup salvo.`
    );
  }

  onStatusChange?.('Validando estrutura e integridade do backup remoto...');
  const inspection = await inspectBackupObject(envelope.payload);
  if (!inspection.canRestore || !inspection.migratedPayload) {
    throw new Error(
      inspection.errors[0] ||
        'Backup remoto inválido ou corrompido. Restauração abortada sem alterar dados locais.'
    );
  }

  savePreSyncSafetyBackup();

  onStatusChange?.('Restaurando módulos no aplicativo via restoreFromRawData...');
  const dataToApply =
    mode === 'merge'
      ? mergeTranspetroBackupData(
          generateCompleteBackupSync().payload,
          inspection.migratedPayload
        )
      : inspection.migratedPayload;

  const restoreResult = restoreFromRawData(dataToApply);
  if (!restoreResult.success) {
    throw new Error(
      restoreResult.message || 'Falha ao restaurar os dados recebidos do Google Drive.'
    );
  }

  if (envelope.fileId) {
    setDriveFileId(envelope.fileId);
  }
  setDriveFileNameMeta(envelope.fileName);
  setDriveFolderNameMeta(envelope.folder);
  if (envelope.revision !== null) {
    setDriveRevision(envelope.revision);
  }
  setDriveSyncValidated(true);
  const nowFormatted = new Date().toLocaleString('pt-BR');
  setLastDriveSyncDate(nowFormatted);
  setLastDriveOperation({
    operationId: createDriveOperationId(),
    clientId: getOrCreateDriveDeviceId(),
    action: mode,
    revision: envelope.revision,
    fileId: envelope.fileId || undefined,
    fileName: envelope.fileName,
    folder: envelope.folder,
    timestamp: nowFormatted,
  });

  const message =
    mode === 'merge'
      ? `Backup "${envelope.fileName}" mesclado com sucesso${
          envelope.revision !== null ? ` (Revisão ${envelope.revision})` : ''
        }!`
      : `Dados restaurados de "${envelope.folder}/${envelope.fileName}"${
          envelope.revision !== null ? ` (Revisão ${envelope.revision})` : ''
        }!`;

  onStatusChange?.(message);

  return {
    success: true,
    message,
    fileId: envelope.fileId,
    fileName: envelope.fileName,
    folder: envelope.folder,
    revision: envelope.revision,
    inspection,
    restoreResult,
  };
}

export async function syncBidirectionalWithGoogleDrive(
  endpoint: string = getDriveEndpoint(),
  onStatusChange?: (statusText: string) => void,
  options?: { preferProxy?: boolean }
): Promise<{
  revision: number | null;
  fileId?: string;
  fileName: string;
  folder: string;
}> {
  let foundExistingRemote = false;
  let remoteRevision: number | null = null;

  try {
    const mergedRes = await restoreBackupFromGoogleDrive(endpoint, onStatusChange, {
      mode: 'merge',
      preferProxy: options?.preferProxy,
    });
    foundExistingRemote = true;
    remoteRevision = mergedRes.revision;
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (
      !msg.includes('não foi encontrado') &&
      !msg.includes('Nenhum arquivo') &&
      !msg.includes('vazio') &&
      !msg.includes('não possui backup salvo')
    ) {
      throw err;
    }
    onStatusChange?.('Nenhum backup prévio localizado no Drive. Criando arquivo inicial...');
  }

  const pushRes = await pushBackupToGoogleDrive(endpoint, onStatusChange, {
    allowCreateIfMissing: !foundExistingRemote && !getDriveFileId(),
    expectedRevision: foundExistingRemote ? remoteRevision : getDriveRevision() ?? 0,
    preferProxy: options?.preferProxy,
  });

  return {
    revision: pushRes.revision,
    fileId: pushRes.fileId,
    fileName: pushRes.fileName,
    folder: pushRes.folder,
  };
}

/**
 * Retorna o código do Google Apps Script configurado para marianzo.cs@gmail.com
 * com pasta BACKUP_PETROBRAS, arquivo único Petrobras_Enfase_Operacao_Jr.json,
 * controle de revisão atômico (LockService) e verificação opcional de SYNC_SECRET.
 */
export function getGoogleAppsScriptTemplate(
  targetFileName: string = GOOGLE_DRIVE_FILE_NAME,
  targetFolderName: string = GOOGLE_DRIVE_BACKUP_FOLDER,
  targetAccountEmail: string = GOOGLE_DRIVE_ACCOUNT_EMAIL
): string {
  return `// ============================================================================
// GOOGLE APPS SCRIPT — SINCRONIZAÇÃO PETROBRAS PARETO RECURSIVO
// Conta Google: ${targetAccountEmail}
// Pasta no Google Drive: "${targetFolderName}"
// Arquivo único de backup: "${targetFolderName}/${targetFileName}"
// ============================================================================
//
// PASSO A PASSO PARA ATIVAR / ATUALIZAR:
// 1. Faça login em https://script.google.com usando a conta ${targetAccountEmail}
// 2. Cole este script completo em Código.gs e salve (Ctrl+S)
// 3. (Opcional recomendado) Em Configurações do Projeto > Propriedades do script,
//    adicione SYNC_SECRET com o mesmo valor configurado em APPS_SCRIPT_SECRET no servidor
// 4. Clique em "Implantar" > "Gerenciar implantações" > Editar > "Nova versão"
//    - Tipo: "Aplicativo da Web"
//    - Executar como: "Eu (${targetAccountEmail})"
//    - QUEM TEM ACESSO: "Qualquer pessoa"
// ============================================================================

var TARGET_FOLDER_NAME = "${targetFolderName}";
var TARGET_FILE_NAME = "${targetFileName}";
var LEGACY_FOLDER_NAME = "${GOOGLE_DRIVE_LEGACY_BACKUP_FOLDER}";
var LEGACY_FILE_NAME = "${GOOGLE_DRIVE_LEGACY_FILE_NAME}";
var EXPECTED_ACCOUNT = "${targetAccountEmail}";

function verifySecretIfConfigured(providedSecret) {
  var expected = PropertiesService.getScriptProperties().getProperty("SYNC_SECRET");
  if (!expected) return true;
  return Boolean(providedSecret) && String(providedSecret) === String(expected);
}

function findFolderByName(name) {
  var folders = DriveApp.getFolders();
  var targetLower = String(name || "").toLowerCase();
  while (folders.hasNext()) {
    var folder = folders.next();
    if (!folder.isTrashed() && folder.getName().trim().toLowerCase() === targetLower) {
      return folder;
    }
  }
  return null;
}

function findBackupFolder() {
  return findFolderByName(TARGET_FOLDER_NAME) || findFolderByName(LEGACY_FOLDER_NAME);
}

function getOrCreateBackupFolder() {
  var existing = findFolderByName(TARGET_FOLDER_NAME);
  if (existing) return existing;
  return DriveApp.createFolder(TARGET_FOLDER_NAME);
}

function readFileRevisionMeta(file) {
  try {
    var desc = file.getDescription() || "";
    if (desc && desc.charAt(0) === "{") {
      var meta = JSON.parse(desc);
      if (meta && meta.__driveSyncMeta && typeof meta.revision === "number") {
        return meta;
      }
    }
  } catch (err) {}
  try {
    var raw = file.getBlob().getDataAsString("UTF-8").trim();
    if (!raw || raw === "{}") {
      return { __driveSyncMeta: true, revision: 0 };
    }
  } catch (e2) {}
  return { __driveSyncMeta: true, revision: 0 };
}

function writeFileRevisionMeta(file, revision, operationId, clientId) {
  var meta = {
    __driveSyncMeta: true,
    revision: revision,
    operationId: operationId || "",
    clientId: clientId || "",
    updatedAt: new Date().toISOString()
  };
  file.setDescription(JSON.stringify(meta));
}

function collectMatchingFiles(fileIterator, matchingFiles) {
  while (fileIterator.hasNext()) {
    var file = fileIterator.next();
    if (!file || file.isTrashed()) continue;
    var name = file.getName().trim();
    var lower = name.toLowerCase();

    var isPrimaryExact = (lower === TARGET_FILE_NAME.toLowerCase());
    var isLegacyExact = (lower === LEGACY_FILE_NAME.toLowerCase() || lower === "petrobras_enfase_operacao_jr");
    var startsWith = (lower.indexOf("petrobras_enfase_operacao_jr") === 0 || lower.indexOf("plataforma transpetro") === 0);

    if (isPrimaryExact || isLegacyExact || startsWith) {
      matchingFiles.push({
        file: file,
        name: name,
        isExact: isPrimaryExact || isLegacyExact,
        isPrimary: isPrimaryExact,
        startsWith: startsWith,
        updated: file.getLastUpdated().getTime()
      });
    }
  }
}

function findBestExistingBackupFile(preferredFileId) {
  if (preferredFileId) {
    try {
      var byId = DriveApp.getFileById(preferredFileId);
      if (byId && !byId.isTrashed()) {
        return { file: byId, foundById: true };
      }
      return { file: null, foundById: false, missingRequestedId: true };
    } catch (idErr) {
      return { file: null, foundById: false, missingRequestedId: true };
    }
  }

  var matchingFiles = [];
  var primaryFolder = findFolderByName(TARGET_FOLDER_NAME);
  if (primaryFolder) {
    collectMatchingFiles(primaryFolder.getFiles(), matchingFiles);
  }
  if (matchingFiles.length === 0) {
    var legacyFolder = findFolderByName(LEGACY_FOLDER_NAME);
    if (legacyFolder) {
      collectMatchingFiles(legacyFolder.getFiles(), matchingFiles);
    }
  }

  if (matchingFiles.length === 0) {
    try {
      var searchQueries = [
        "title contains 'Petrobras_Enfase_Operacao_Jr' and trashed = false",
        "title contains 'PLATAFORMA TRANSPETRO' and trashed = false"
      ];
      for (var i = 0; i < searchQueries.length; i++) {
        collectMatchingFiles(DriveApp.searchFiles(searchQueries[i]), matchingFiles);
        if (matchingFiles.length > 0) break;
      }
    } catch (errSearch) {}
  }

  if (matchingFiles.length === 0) {
    return { file: null, foundById: false, missingRequestedId: false };
  }

  matchingFiles.sort(function(a, b) {
    if (a.isPrimary && !b.isPrimary) return -1;
    if (!a.isPrimary && b.isPrimary) return 1;
    if (a.isExact && !b.isExact) return -1;
    if (!a.isExact && b.isExact) return 1;
    return b.updated - a.updated;
  });

  return { file: matchingFiles[0].file, foundById: false, missingRequestedId: false };
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  if (!verifySecretIfConfigured(params.secret || "")) {
    return outputResponse(e, {
      success: false,
      code: "UNAUTHORIZED",
      error: "Chave de autenticação inválida no Apps Script."
    });
  }

  var action = params.action || "read";
  var requestedFileId = params.fileId || "";
  var useEnvelope = (params.envelope === "1");
  var lookup = findBestExistingBackupFile(requestedFileId);

  if (!lookup.file && action === "init") {
    var folder = getOrCreateBackupFolder();
    var createdFile = folder.createFile(TARGET_FILE_NAME, "{}", MimeType.PLAIN_TEXT);
    writeFileRevisionMeta(createdFile, 0, params.operationId || "", params.clientId || "");
    return outputResponse(e, {
      __driveEnvelope: true,
      success: true,
      initialized: true,
      created: true,
      fileId: createdFile.getId(),
      fileName: createdFile.getName(),
      folder: folder.getName(),
      revision: 0,
      updated: createdFile.getLastUpdated().toISOString(),
      payload: {}
    });
  }

  if (!lookup.file) {
    return outputResponse(e, {
      success: false,
      code: "FILE_NOT_FOUND",
      error: "Nenhum arquivo '" + TARGET_FILE_NAME + "' foi encontrado na pasta '" + TARGET_FOLDER_NAME + "' do Google Drive (" + EXPECTED_ACCOUNT + ")."
    });
  }

  var selected = lookup.file;
  var revMeta = readFileRevisionMeta(selected);
  try {
    var content = selected.getBlob().getDataAsString("UTF-8");
    var parsed = content && content.trim() ? JSON.parse(content) : {};
    if (useEnvelope || action === "init") {
      return outputResponse(e, {
        __driveEnvelope: true,
        success: true,
        initialized: action === "init",
        created: false,
        fileId: selected.getId(),
        fileName: selected.getName(),
        folder: TARGET_FOLDER_NAME,
        revision: revMeta.revision,
        updated: selected.getLastUpdated().toISOString(),
        payload: parsed
      });
    }
    return outputResponse(e, parsed);
  } catch (parseErr) {
    return outputResponse(e, {
      success: false,
      error: "O arquivo '" + selected.getName() + "' foi localizado, mas seu conteúdo não é um JSON válido: " + parseErr.message
    });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : "";
    if (!rawBody) {
      return ContentService.createTextOutput(JSON.stringify({ success: false, error: "Nenhum dado recebido no POST." }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var bodyObj = JSON.parse(rawBody);
    if (!verifySecretIfConfigured(bodyObj.secret || "")) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        code: "UNAUTHORIZED",
        error: "Chave de autenticação inválida no Apps Script."
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var targetFileId = null;
    var allowCreateIfMissing = false;
    var expectedRevision = null;
    var operationId = bodyObj.operationId || "";
    var clientId = bodyObj.clientId || "";
    var payloadToSave = bodyObj;

    if (bodyObj && bodyObj.__driveWriteRequest && bodyObj.payload) {
      targetFileId = bodyObj.targetFileId || null;
      allowCreateIfMissing = Boolean(bodyObj.allowCreateIfMissing);
      if (typeof bodyObj.expectedRevision === "number") {
        expectedRevision = bodyObj.expectedRevision;
      }
      payloadToSave = bodyObj.payload;
    }

    var contentToSave = JSON.stringify(payloadToSave, null, 2);
    var lookup = findBestExistingBackupFile(targetFileId);

    if (lookup.missingRequestedId) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        code: "FILE_NOT_FOUND",
        error: "O arquivo original (ID: " + targetFileId + ") não foi encontrado no Google Drive. Operação interrompida para evitar duplicatas."
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var targetFile = lookup.file;
    var folderName = TARGET_FOLDER_NAME;
    var currentRevision = 0;

    if (targetFile) {
      var revMeta = readFileRevisionMeta(targetFile);
      currentRevision = revMeta.revision;

      if (expectedRevision !== null && currentRevision !== expectedRevision) {
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          code: "REVISION_CONFLICT",
          remoteRevision: currentRevision,
          expectedRevision: expectedRevision,
          fileId: targetFile.getId(),
          fileName: targetFile.getName(),
          folder: folderName,
          error: "Conflito de revisão bloqueado: o Drive está na revisão " + currentRevision + ", mas este dispositivo esperava revisão " + expectedRevision + ". Restaure ou mescle antes de salvar."
        })).setMimeType(ContentService.MimeType.JSON);
      }

      targetFile.setContent(contentToSave);
    } else {
      if (!allowCreateIfMissing) {
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          code: "FILE_NOT_FOUND",
          error: "Arquivo '" + TARGET_FILE_NAME + "' não encontrado na pasta '" + TARGET_FOLDER_NAME + "'. Nenhuma cópia duplicada foi criada."
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var folder = getOrCreateBackupFolder();
      folderName = folder.getName();
      targetFile = folder.createFile(TARGET_FILE_NAME, contentToSave, MimeType.PLAIN_TEXT);
      currentRevision = 0;
    }

    var nextRevision = currentRevision + 1;
    writeFileRevisionMeta(targetFile, nextRevision, operationId, clientId);

    return ContentService.createTextOutput(JSON.stringify({
      success: true,
      message: "Arquivo '" + targetFile.getName() + "' atualizado no Google Drive (Revisão " + nextRevision + ")!",
      account: EXPECTED_ACCOUNT,
      folder: folderName,
      fileId: targetFile.getId(),
      fileName: targetFile.getName(),
      revision: nextRevision,
      operationId: operationId,
      clientId: clientId,
      updated: targetFile.getLastUpdated().toISOString()
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    try { lock.releaseLock(); } catch (eLock) {}
  }
}

function outputResponse(e, data) {
  var callback = (e && e.parameter && e.parameter.callback) || "";
  if (callback) {
    var jsOutput = callback + "(" + JSON.stringify(data) + ");";
    return ContentService.createTextOutput(jsOutput)
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
`;
}
