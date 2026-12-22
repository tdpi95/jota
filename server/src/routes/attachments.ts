// Attachment upload/serve routes (milestone 27, PLAN.md "File attachments").
// Thin: all storage logic lives in services/attachments.ts.

import { type RequestHandler, Router } from 'express';
import multer from 'multer';

import * as attachmentService from '../services/attachments.js';
import * as workspaceService from '../services/workspaces.js';

const router = Router();

// Uploads are buffered in memory, so cap them (milestone 40). JOTA_MAX_UPLOAD_MB
// overrides the default; a non-positive or unparsable value falls back to it.
const DEFAULT_MAX_UPLOAD_MB = 50;
export function maxUploadBytes(env: NodeJS.ProcessEnv = process.env): number {
  const mb = Number(env.JOTA_MAX_UPLOAD_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_UPLOAD_MB) * 1024 * 1024;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxUploadBytes(), files: 1 } });

// multer's own errors (too large, unexpected field) become a 4xx with a
// readable message instead of falling through to the generic 500 handler.
const uploadSingleFile: RequestHandler = (req, res, next) => {
  upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? `file is larger than the ${Math.round(maxUploadBytes() / (1024 * 1024))} MB upload limit`
          : err.message;
      next(new attachmentService.AttachmentServiceError(message, status));
      return;
    }
    next(err);
  });
};

router.post('/:folder', uploadSingleFile, (req, res, next) => {
  try {
    const { folder } = req.params;
    if (!attachmentService.isAttachmentFolder(folder)) {
      throw new attachmentService.AttachmentServiceError(`unknown attachment folder "${folder}"`, 400);
    }
    if (!req.file) {
      throw new attachmentService.AttachmentServiceError('no file uploaded (expected multipart field "file")', 400);
    }
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const attachment = attachmentService.saveAttachment(workspace.path, folder, req.file.originalname, req.file.buffer, 'api');
    res.status(201).json({ attachment });
  } catch (err) {
    next(err);
  }
});

router.get('/:folder/:filename', (req, res, next) => {
  try {
    const { folder, filename } = req.params;
    if (!attachmentService.isAttachmentFolder(folder)) {
      throw new attachmentService.AttachmentServiceError(`unknown attachment folder "${folder}"`, 400);
    }
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const dir = attachmentService.attachmentsDirPath(workspace.path, folder);
    // A page or drawing can carry scripts, which would run as jota.
    if (/\.(x?html?|svgz?|xml|xsl)$/i.test(filename)) res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    res.sendFile(filename, { root: dir }, (err) => {
      if (err) next(attachmentService.attachmentNotFoundError(folder, filename));
    });
  } catch (err) {
    next(err);
  }
});

export default router;
