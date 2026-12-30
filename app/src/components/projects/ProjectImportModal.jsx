import { useRef, useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { X, Upload, AlertCircle, Info } from "lucide-react";
import FileUploader from "@widgetizer/editor-ui/components/ui/FileUploader.jsx";
import Button from "@widgetizer/editor-ui/components/ui/Button.jsx";
import { importProject } from "@widgetizer/editor-ui/queries/projectManager";
import { isThemeInstalled } from "@widgetizer/editor-ui/queries/themeManager";
import useAppSettings from "@widgetizer/editor-ui/hooks/useAppSettings";
import useToastStore from "@widgetizer/editor-ui/stores/toastStore";
import { showRejectedFiles } from "@widgetizer/editor-ui/utils/uploadFeedback";
import { ZIP_ACCEPT, mapDropzoneRejections, validateZipFiles } from "@widgetizer/editor-ui/utils/uploadValidation";
import { readBackupTheme } from "../../lib/backupManifest";

// The theme a backup was made with, when this installation doesn't have it.
// `null` covers both "installed" and "can't tell" (an unreadable file, a failed
// request).
async function findMissingTheme(file) {
  const theme = await readBackupTheme(file);
  if (!theme) return null;
  return (await isThemeInstalled(theme)) === false ? theme : null;
}

export default function ProjectImportModal({ isOpen, onClose, onSuccess }) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const showToast = useToastStore((state) => state.showToast);
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({});
  const [error, setError] = useState(null);
  const [checkingTheme, setCheckingTheme] = useState(false);
  const [missingTheme, setMissingTheme] = useState(null);
  const abortControllerRef = useRef(null);
  // The file whose theme check is in flight; a newer choice or a close replaces
  // it, so a late answer for an older file is dropped.
  const themeCheckRef = useRef(null);

  const maxSizeMB = settings?.export?.maxImportSizeMB || 500;
  const canClose = !uploading;

  const handleClose = useCallback(() => {
    if (!canClose) {
      return;
    }

    themeCheckRef.current = null;
    setCheckingTheme(false);
    setMissingTheme(null);
    setSelectedFile(null);
    setError(null);
    setUploading(false);
    setUploadProgress({});
    onClose();
  }, [canClose, onClose]);

  // Close on Escape, matching the X / Cancel / outside-click paths (blocked mid-upload via canClose).
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") handleClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleClose]);

  if (!isOpen) return null;

  const handleFileSelect = async (files) => {
    const { valid, rejected } = validateZipFiles(files, { maxSizeMB, multiple: false });

    if (rejected.length > 0) {
      themeCheckRef.current = null;
      setCheckingTheme(false);
      setMissingTheme(null);
      setError(rejected[0].reason);
      setSelectedFile(null);
      showRejectedFiles(showToast, rejected);
      return;
    }

    if (valid.length === 0) return;

    const file = valid[0];
    setSelectedFile(file);
    setError(null);

    // A backup imports without its theme installed, but the user should know
    // before the upload what the project will go without.
    setMissingTheme(null);
    themeCheckRef.current = file;
    setCheckingTheme(true);
    const missing = await findMissingTheme(file);
    if (themeCheckRef.current !== file) return;
    themeCheckRef.current = null;
    setCheckingTheme(false);
    setMissingTheme(missing);
  };

  const handleImport = async () => {
    if (!selectedFile) {
      setError(t("projects.importModal.noFileSelected"));
      return;
    }
    if (checkingTheme) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setUploading(true);
    setUploadProgress({ [selectedFile.name]: 0 });
    setError(null);

    try {
      const result = await importProject(selectedFile, {
        onProgress: (progress) => {
          setUploadProgress((prev) => ({ ...prev, [selectedFile.name]: progress }));
        },
        signal: controller.signal,
      });

      setUploadProgress({ [selectedFile.name]: 100 });
      const importedProject = result.processedFiles?.[0] || result;
      onSuccess?.(importedProject);
    } catch (err) {
      if (err?.name === "AbortError" || err?.aborted) {
        return;
      }

      const message = err.message || t("projects.importModal.importError");
      setError(message);
      showRejectedFiles(showToast, [{ originalName: selectedFile.name, reason: message }], {
        summaryMessage: t("projects.importModal.importError"),
      });
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setUploading(false);
        setUploadProgress({});
      }
    }
  };

  const handleCancel = () => {
    if (uploading && abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    themeCheckRef.current = null;
    setCheckingTheme(false);
    setMissingTheme(null);
    setSelectedFile(null);
    setError(null);
    setUploading(false);
    setUploadProgress({});
    abortControllerRef.current = null;
    onClose();
  };

  const handleReject = (fileRejections) => {
    const rejected = mapDropzoneRejections(fileRejections, { maxSizeMB });
    if (rejected.length > 0) {
      themeCheckRef.current = null;
      setCheckingTheme(false);
      setMissingTheme(null);
      setSelectedFile(null);
      setError(rejected[0].reason);
      showRejectedFiles(showToast, rejected);
    }
  };

  // Prevent clicks inside the modal from closing it
  const handleModalClick = (e) => {
    e.stopPropagation();
  };

  return (
    <div
      className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={canClose ? handleClose : undefined}
    >
      <div
        className="bg-white rounded-lg shadow-lg max-w-lg w-full overflow-hidden max-h-[90vh] flex flex-col"
        onClick={handleModalClick}
      >
        {/* Header */}
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-slate-800">{t("projects.importModal.title")}</h3>
          <button
            onClick={handleClose}
            disabled={!canClose}
            className="p-1 rounded transition-colors hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
            aria-label={t("common.close")}
          >
            <X size={20} className="text-slate-600" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 flex-1 overflow-y-auto">
          <>
            <p className="text-slate-600 mb-4">{t("projects.importModal.description")}</p>

            <FileUploader
              onUpload={handleFileSelect}
              onReject={handleReject}
              uploading={uploading}
              uploadProgress={uploadProgress}
              uploadingFiles={selectedFile ? [selectedFile.name] : []}
              accept={ZIP_ACCEPT}
              multiple={false}
              maxSize={maxSizeMB * 1024 * 1024}
              title={t("projects.importModal.uploadTitle")}
              description={t("projects.importModal.uploadDescription")}
              maxSizeText={t("projects.importModal.maxSize", { max: maxSizeMB })}
            />

            {selectedFile && !uploading && (
              <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded-sm">
                <div className="flex items-center gap-2">
                  <Upload size={16} className="text-slate-500" />
                  <span className="text-sm font-medium text-slate-700">{selectedFile.name}</span>
                  <span className="text-xs text-slate-500">({(selectedFile.size / 1024 / 1024).toFixed(2)} MB)</span>
                </div>
              </div>
            )}

            {missingTheme && (
              <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded-sm flex items-start gap-2">
                <Info size={20} className="text-amber-600 shrink-0 mt-0.5" />
                <p className="text-sm text-amber-900">
                  {t("projects.importModal.themeNotInstalled", { theme: missingTheme })}
                </p>
              </div>
            )}

            {error && (
              <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-sm flex items-start gap-2">
                <AlertCircle size={20} className="text-red-500 shrink-0 mt-0.5" />
                <p className="text-sm text-red-600">{error}</p>
              </div>
            )}
          </>
        </div>

        {/* Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
          <Button onClick={handleCancel} variant="secondary">
            {t("common.cancel")}
          </Button>
          <Button
            onClick={handleImport}
            disabled={!selectedFile || uploading || checkingTheme}
            loading={uploading || checkingTheme}
          >
            {t("projects.importModal.importButton")}
          </Button>
        </div>
      </div>
    </div>
  );
}
