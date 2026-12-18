/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// Keep AWS runtime imports in the package that declares the dependencies.
export { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
export { NodeHttpHandler } from '@smithy/node-http-handler';
