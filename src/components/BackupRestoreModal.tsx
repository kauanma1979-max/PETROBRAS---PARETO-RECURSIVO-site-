import React, { useState, useRef, useEffect } from 'react';
import {
  Download,
  Upload,
  CheckCircle2,
  AlertTriangle,
  Database,
  Calendar,
  BookOpen,
  HelpCircle,
  Link as LinkIcon,
  Sparkles,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import {
  BACKUP_FILE_NAME,
  BACKUP_MODULES_REGISTRY,
  downloadValidatedBackupFile,
  getBackupStats,
  BackupStats,
  getBackupJsonString,
  inspectBackupFromFile,
  applyInspectedBackupRestore,
  type BackupExportStage,
  type BackupIntegrityReport,
} from '../utils/backupStorage';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';

interface BackupRestoreModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDataRestored?: () => void;
}

const EXPORT_STAGE_LABELS: Record<BackupExportStage, string> = {
  preparing: 'Preparando módulos e rascunhos...',
  collecting: 'Coletando dados de todos os armazenamentos...',
  verifying_modules: 'Calculando hash SHA-256 e verificando cobertura...',
  validating_integrity: 'Validando integridade estrutural...',
  generating_file: 'Gerando arquivo JSON único...',
  completed: 'Backup completo validado e gerado!',
  error: 'Falha ao validar ou gerar backup.',
};

export const BackupRestoreModal: React.FC<BackupRestoreModalProps> = ({
  isOpen,
  onClose,
  onDataRestored,
}) => {
  const [stats, setStats] = useState<BackupStats>(getBackupStats());
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportStage, setExportStage] = useState<BackupExportStage | null>(null);
  const [lastIntegrityReport, setLastIntegrityReport] = useState<BackupIntegrityReport | null>(null);
  const [lastExportDate, setLastExportDate] = useState<string | null>(null);

  const [isRestoring, setIsRestoring] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [backupSizeBytes, setBackupSizeBytes] = useState<number>(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refreshLocalViews = () => {
    setStats(getBackupStats());
    try {
      setBackupSizeBytes(getBackupJsonString().length);
    } catch {
      setBackupSizeBytes(0);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setFeedback(null);
      setExportStage(null);
      refreshLocalViews();
    }
  }, [isOpen]);

  const handleExport = async () => {
    if (isExporting) return;
    setIsExporting(true);
    setFeedback(null);
    setExportStage('preparing');
    try {
      const bundle = await downloadValidatedBackupFile((stage) => {
        setExportStage(stage);
      });
      setLastIntegrityReport(bundle.report);
      setLastExportDate(bundle.payload.exportDateFormatted || new Date().toLocaleString('pt-BR'));
      setFeedback({
        type: 'success',
        message: `Arquivo "${BACKUP_FILE_NAME}" validado (SHA-256) e baixado com ${bundle.report.totalModulesExported}/${bundle.report.totalModulesIdentified} módulos e ${bundle.report.totalRecords} registros.`,
      });
      refreshLocalViews();
      setBackupSizeBytes(bundle.jsonString.length);
    } catch (e: any) {
      setExportStage('error');
      setFeedback({
        type: 'error',
        message: `Falha ao gerar backup: ${e?.message || 'Erro desconhecido'}`,
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || isRestoring) return;

    setIsRestoring(true);
    setFeedback(null);

    try {
      const inspection = await inspectBackupFromFile(file);
      if (!inspection.canRestore) {
        setFeedback({
          type: 'error',
          message:
            inspection.errors[0] ||
            'O arquivo selecionado apresentou falhas na verificação e não pode ser restaurado.',
        });
        return;
      }

      const result = await applyInspectedBackupRestore(inspection, {
        preserveCurrentStateInStorage: false,
      });

      if (result.success) {
        setFeedback({ type: 'success', message: result.message });
        refreshLocalViews();
        if (onDataRestored) onDataRestored();
      } else {
        setFeedback({
          type: 'error',
          message: result.message,
        });
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: `Falha ao restaurar arquivo: ${err?.message || 'Erro de leitura'}`,
      });
    } finally {
      setIsRestoring(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const jsonSizeKB = (backupSizeBytes / 1024).toFixed(1);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="2xl"
      title="Backup e Restauração"
      subtitle="Exporte ou restaure seu progresso manualmente via arquivo .JSON"
      icon={<Database className="w-5 h-5" />}
      footer={
        <div className="flex items-center justify-end w-full">
          <Button variant="outline" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      }
    >
      <div className="p-5 sm:p-6 space-y-5">
        {/* Current Stats Overview */}
        <div className="bg-[#F6F8F7] border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="text-xs font-semibold text-slate-700 flex flex-wrap items-center justify-between gap-2">
            <span>Status dos Dados Armazenados ({stats.totalModules}/{BACKUP_MODULES_REGISTRY.length} módulos)</span>
            <span className="text-xs font-semibold text-[#006837] font-mono tabular-nums">
              {stats.totalRecordsAllModules} registros · {stats.totalKeys} chaves · {jsonSizeKB} KB
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div className="bg-white p-2.5 rounded-lg border border-slate-200 text-center">
              <div className="text-[11px] text-slate-600 flex items-center justify-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-[#008542]" aria-hidden="true" />
                <span>Anotações Dias</span>
              </div>
              <div className="text-sm font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
                {stats.scheduleNotesCount}
              </div>
            </div>
            <div className="bg-white p-2.5 rounded-lg border border-slate-200 text-center">
              <div className="text-[11px] text-slate-600 flex items-center justify-center gap-1">
                <BookOpen className="w-3.5 h-3.5 text-orange-600" aria-hidden="true" />
                <span>Tópicos Edital</span>
              </div>
              <div className="text-sm font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
                {stats.verticalTopicsCount}
              </div>
            </div>
            <div className="bg-white p-2.5 rounded-lg border border-slate-200 text-center">
              <div className="text-[11px] text-slate-600 flex items-center justify-center gap-1">
                <HelpCircle className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
                <span>Caderno Erros</span>
              </div>
              <div className="text-sm font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
                {stats.errorNotebookCount}
              </div>
            </div>
            <div className="bg-white p-2.5 rounded-lg border border-slate-200 text-center">
              <div className="text-[11px] text-slate-600 flex items-center justify-center gap-1">
                <LinkIcon className="w-3.5 h-3.5 text-[#006837]" aria-hidden="true" />
                <span>Links & Materiais</span>
              </div>
              <div className="text-sm font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
                {stats.materialLinksCount}
              </div>
            </div>
            <div className="bg-white p-2.5 rounded-lg border border-slate-200 text-center col-span-2 sm:col-span-1">
              <div className="text-[11px] text-slate-600 flex items-center justify-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-sky-700" aria-hidden="true" />
                <span>Registros Foco</span>
              </div>
              <div className="text-sm font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
                {stats.focusLogsCount}
              </div>
            </div>
          </div>
        </div>

        {/* Feedback */}
        {feedback && (
          <div
            role="alert"
            className={`p-3.5 rounded-xl text-xs flex items-start gap-2.5 border ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                : 'bg-rose-50 text-rose-900 border-rose-200'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="leading-relaxed font-medium">{feedback.message}</div>
          </div>
        )}

        {/* Export Progress & Integrity Report */}
        {exportStage && exportStage !== 'completed' && exportStage !== 'error' && (
          <div className="bg-[#E6F4EC]/60 border border-[#008542]/25 rounded-xl p-3 flex items-center gap-2.5 text-xs text-[#071F14] font-medium">
            <Loader2 className="w-4 h-4 animate-spin text-[#008542] shrink-0" aria-hidden="true" />
            <span>{EXPORT_STAGE_LABELS[exportStage]}</span>
          </div>
        )}

        {lastIntegrityReport && (
          <div className="bg-white border border-emerald-200 rounded-xl p-4 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <div className="flex items-center gap-2 font-bold text-[#071F14]">
                <ShieldCheck className="w-4 h-4 text-[#008542]" aria-hidden="true" />
                <span>Relatório de Integridade do Backup</span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-md text-[11px] font-bold font-mono ${
                  lastIntegrityReport.complete
                    ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                    : 'bg-rose-100 text-rose-900 border border-rose-300'
                }`}
              >
                {lastIntegrityReport.complete ? 'COMPLETO' : 'INCOMPLETO'}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div className="bg-[#F6F8F7] rounded-lg p-2 border border-slate-200">
                <div className="text-slate-500">Data/Hora</div>
                <div className="font-mono font-semibold text-slate-900 truncate">
                  {lastExportDate || '-'}
                </div>
              </div>
              <div className="bg-[#F6F8F7] rounded-lg p-2 border border-slate-200">
                <div className="text-slate-500">Módulos / Chaves</div>
                <div className="font-mono font-semibold text-slate-900">
                  {lastIntegrityReport.totalModulesExported}/{lastIntegrityReport.totalModulesIdentified} ·{' '}
                  {lastIntegrityReport.totalKeysExported} chaves
                </div>
              </div>
              <div className="bg-[#F6F8F7] rounded-lg p-2 border border-slate-200">
                <div className="text-slate-500">Registros / Tamanho</div>
                <div className="font-mono font-semibold text-slate-900">
                  {lastIntegrityReport.totalRecords} · {(lastIntegrityReport.sizeBytes / 1024).toFixed(1)} KB
                </div>
              </div>
              <div className="bg-[#F6F8F7] rounded-lg p-2 border border-slate-200">
                <div className="text-slate-500">SHA-256</div>
                <div className="font-mono font-semibold text-[#006837] truncate" title={lastIntegrityReport.sha256}>
                  {lastIntegrityReport.sha256 ? lastIntegrityReport.sha256.slice(0, 16) + '...' : '-'}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* File based Backup / Restore */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="border border-slate-200 rounded-xl p-5 bg-white space-y-3 flex flex-col justify-between">
            <div className="space-y-1.5">
              <div className="w-9 h-9 rounded-lg bg-[#E6F4EC] text-[#006837] border border-[#008542]/25 flex items-center justify-center">
                <Download className="w-4 h-4" aria-hidden="true" />
              </div>
              <h4 className="text-sm font-display font-bold text-slate-900">1. Baixar Arquivo Único (.JSON)</h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                Gera o download automático de <strong>{BACKUP_FILE_NAME}</strong> com 100% dos módulos validados e checksum SHA-256.
              </p>
            </div>
            <div className="pt-2">
              <Button
                id="btn-modal-export-backup"
                variant="primary"
                size="md"
                isLoading={isExporting}
                onClick={handleExport}
                leftIcon={!isExporting ? <Download className="w-4 h-4" /> : undefined}
                className="w-full"
              >
                {isExporting ? 'Gerando e Validando...' : 'Baixar Backup (.JSON)'}
              </Button>
            </div>
          </div>

          <div className="border border-slate-200 rounded-xl p-5 bg-white space-y-3 flex flex-col justify-between">
            <div className="space-y-1.5">
              <div className="w-9 h-9 rounded-lg bg-orange-50 text-orange-700 border border-orange-200 flex items-center justify-center">
                <Upload className="w-4 h-4" aria-hidden="true" />
              </div>
              <h4 className="text-sm font-display font-bold text-slate-900">2. Restaurar de Arquivo</h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                Selecione um arquivo <strong>.json</strong> (v1, v2.2 ou v2.3) para validar a integridade e restaurar seus dados diretamente.
              </p>
            </div>
            <div className="pt-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileChange}
                className="hidden"
                id="input-file-backup"
              />
              <Button
                id="btn-modal-import-backup"
                variant="secondary"
                size="md"
                isLoading={isRestoring}
                onClick={() => fileInputRef.current?.click()}
                leftIcon={!isRestoring ? <Upload className="w-4 h-4" /> : undefined}
                className="w-full"
              >
                {isRestoring ? 'Restaurando...' : 'Selecionar Arquivo JSON'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
};
