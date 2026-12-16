"use client";

import { useRender } from "@base-ui/react/use-render";
import { ownApiFetch } from "@asym/database/own-api";
import {
  uploadToCloudinary,
  isCloudinaryEnabled,
} from "@asym/lib/cloudinary-client";
import {
  MAX_FUNCTION_IMAGE_BYTES,
  validateImageFile,
  loadImageAsDataUrl,
  validateImageLoads,
  getErrorMessage,
  createDownscaledPreview,
  formatFileSize,
} from "@asym/lib/image-utils";
import type { ImageValidationResult } from "@asym/lib/image-utils";
import { Loader2, Upload, X } from "lucide-react";
import Image from "next/image";
import type { ImageLoader } from "next/image";
import * as React from "react";
import { useState, useRef, useCallback } from "react";
import { toast } from "sonner";

import { cn } from "@asym/ui/lib/utils";

import { ImageCropper } from "./image-cropper";
import {
  composeEventHandlers,
  isKeyboardClickKey,
  resolveButtonTriggerType,
} from "./image-upload-helpers";
import { hasErrorText, hasUrlText } from "../../lib/api-body";
import { runDetached } from "../../lib/detached";
import { isCallable } from "../../lib/guards";
import { isEmptyNode } from "../../lib/react-node";
import { Button } from "../shadcn/button";

const passthroughImageLoader: ImageLoader = ({ src }) => src;

export interface ImageUploadProps {
  value?: string;
  onChange: (url: string) => void;
  onRemove?: () => void;
  bucket?: string;
  path?: string;
  aspect?: number;
  className?: string;
  children?: React.ReactNode | ImageUploadChildrenRenderer;
  disabled?: boolean;
  uploadFile?: (file: File) => Promise<string>;
  triggerAriaLabel?: string;
}

export interface ImageUploadChildProps {
  isUploading: boolean;
  openFilePicker: () => void;
}

export type ImageUploadChildrenRenderer = (
  props: ImageUploadChildProps,
) => React.ReactNode;

function hasTriggerContent(children: ImageUploadProps["children"]): boolean {
  return isCallable(children) || !isEmptyNode(children);
}

function resolveImageUploadChildren(
  children: ImageUploadProps["children"],
  props: ImageUploadChildProps,
): React.ReactNode {
  if (!hasTriggerContent(children)) {
    return null;
  }

  return isCallable(children) ? children(props) : children;
}

function isBaseButtonElement(
  element: React.ReactElement,
): element is React.ReactElement<React.ComponentProps<typeof Button>> {
  return element.type === Button;
}

function isNativeButtonElement(
  element: React.ReactElement,
): element is React.ReactElement<React.ComponentProps<"button">> {
  return element.type === "button";
}

function ImageUploadRenderedTrigger({
  element,
  isInteractive,
  openFilePicker,
  triggerAriaLabel,
  sharedClassName,
}: {
  element: React.ReactElement;
  isInteractive: boolean;
  openFilePicker: () => void;
  triggerAriaLabel?: string;
  sharedClassName: string;
}) {
  return useRender({
    render: element,
    props: {
      role: "button",
      tabIndex: isInteractive ? 0 : -1,
      "aria-disabled": isInteractive ? undefined : true,
      "aria-label": triggerAriaLabel,
      className: sharedClassName,
      onClick: isInteractive
        ? (event: React.MouseEvent) => {
            if (!event.defaultPrevented) {
              openFilePicker();
            }
          }
        : undefined,
      onKeyDown: (event: React.KeyboardEvent) => {
        if (
          event.defaultPrevented ||
          !isInteractive ||
          !isKeyboardClickKey(event.key)
        ) {
          return;
        }

        event.preventDefault();
        openFilePicker();
      },
    },
  });
}

function ImageUploadElementTrigger({
  element,
  isInteractive,
  isDragging,
  openFilePicker,
  triggerAriaLabel,
  sharedClassName,
  isUploading,
}: {
  element: React.ReactElement;
  isInteractive: boolean;
  isDragging: boolean;
  openFilePicker: () => void;
  triggerAriaLabel?: string;
  sharedClassName: string;
  isUploading: boolean;
}) {
  if (isBaseButtonElement(element)) {
    const { disabled, focusableWhenDisabled, onClick, type, ...rest } =
      element.props;

    return (
      <div
        className={cn(
          isDragging && "ring-2 ring-ring ring-offset-2 rounded-lg",
        )}
      >
        <Button
          {...rest}
          data-dragging={isDragging ? "" : undefined}
          type={resolveButtonTriggerType(type)}
          disabled={Boolean(disabled) || !isInteractive}
          focusableWhenDisabled={focusableWhenDisabled ?? isUploading}
          aria-disabled={isInteractive ? undefined : true}
          onClick={composeEventHandlers(
            onClick,
            isInteractive ? () => openFilePicker() : undefined,
          )}
        />
      </div>
    );
  }

  if (isNativeButtonElement(element)) {
    const { className, disabled, onClick, type, ...rest } = element.props;
    const resolvedType = resolveButtonTriggerType(type);

    const nativeButtonProps = {
      ...rest,
      disabled: Boolean(disabled) || !isInteractive,
      "aria-disabled": isInteractive ? undefined : true,
      className: cn(className, sharedClassName),
      onClick: composeEventHandlers(
        onClick,
        isInteractive ? () => openFilePicker() : undefined,
      ),
    };

    if (resolvedType === "submit") {
      return <button {...nativeButtonProps} type="submit" />;
    }

    if (resolvedType === "reset") {
      return <button {...nativeButtonProps} type="reset" />;
    }

    return <button {...nativeButtonProps} type="button" />;
  }

  return (
    <ImageUploadRenderedTrigger
      element={element}
      isInteractive={isInteractive}
      openFilePicker={openFilePicker}
      triggerAriaLabel={triggerAriaLabel}
      sharedClassName={sharedClassName}
    />
  );
}

function ImageUploadCustomTrigger({
  children,
  isInteractive,
  isDragging,
  disabled,
  isUploading,
  openFilePicker,
  triggerAriaLabel,
}: {
  children: ImageUploadProps["children"];
  isInteractive: boolean;
  isDragging: boolean;
  disabled: boolean;
  isUploading: boolean;
  openFilePicker: () => void;
  triggerAriaLabel?: string;
}) {
  const content = resolveImageUploadChildren(children, {
    isUploading,
    openFilePicker,
  });

  const sharedClassName = cn(
    "cursor-pointer",
    isDragging && "ring-2 ring-ring ring-offset-2 rounded-lg",
    (disabled || isUploading) && "cursor-not-allowed opacity-50",
  );

  const isSingleElement = React.isValidElement(content);

  if (isSingleElement) {
    return (
      <ImageUploadElementTrigger
        element={content}
        isInteractive={isInteractive}
        isDragging={isDragging}
        openFilePicker={openFilePicker}
        triggerAriaLabel={triggerAriaLabel}
        sharedClassName={sharedClassName}
        isUploading={isUploading}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={isInteractive ? openFilePicker : undefined}
      disabled={!isInteractive}
      aria-label={triggerAriaLabel}
      className={cn(
        "border-0 bg-transparent p-0 text-inherit",
        sharedClassName,
      )}
    >
      {content}
    </button>
  );
}

function ImageUploadDefaultContent({
  value,
  onRemove,
  isUploading,
  disabled,
  isDragging,
  openFilePicker,
}: {
  value?: string;
  onRemove?: () => void;
  isUploading: boolean;
  disabled: boolean;
  isDragging: boolean;
  openFilePicker: () => void;
}) {
  const labelId = React.useId();

  return (
    <div className="flex flex-col items-center gap-4">
      {value ? (
        <div className="relative group">
          <Image
            src={value}
            alt="Uploaded"
            width={96}
            height={96}
            loader={passthroughImageLoader}
            unoptimized
            className="border-border size-24 rounded-full border-2 object-cover"
          />
          {onRemove && (
            <div className="absolute -top-1 -right-1">
              <Button
                type="button"
                variant="destructive"
                size="icon-sm"
                disabled={disabled || isUploading}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove();
                }}
                aria-label="Remove image"
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
      ) : (
        <Button
          type="button"
          variant="upload"
          size="avatar"
          onClick={openFilePicker}
          disabled={isUploading || disabled}
          focusableWhenDisabled={isUploading}
          aria-labelledby={labelId}
          data-dragging={isDragging ? "" : undefined}
        >
          <span id={labelId} className="sr-only">
            {isUploading ? "Uploading image" : "Upload image"}
          </span>
          {isUploading ? (
            <Loader2 className="text-muted-foreground size-6 animate-spin" />
          ) : (
            <>
              <Upload className="text-muted-foreground size-6" />
              <span className="text-muted-foreground text-xs font-bold uppercase tracking-widest">
                Upload
              </span>
            </>
          )}
        </Button>
      )}
    </div>
  );
}

function invalidImageMessage({
  message,
  error,
}: ImageValidationResult): string {
  if (message !== undefined && message !== "") {
    return message;
  }

  return error === undefined
    ? "An error occurred while processing the image"
    : getErrorMessage(error);
}

async function uploadWithBackendProcessing(
  blob: Blob,
  bucket: string,
  path: string,
): Promise<string> {
  const formData = new FormData();
  formData.append("file", blob, "image.webp");
  formData.append("bucket", bucket);
  formData.append("path", path);

  const response = await ownApiFetch("/api/upload/image", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const error: unknown = await response.json();
    throw new Error(
      hasErrorText(error) && error.error !== "" ? error.error : "Upload failed",
    );
  }

  const data: unknown = await response.json();

  if (!hasUrlText(data)) {
    throw new Error("Upload failed");
  }

  return data.url;
}

export function ImageUpload({
  value,
  onChange,
  onRemove,
  bucket = "profiles",
  path = "avatars",
  aspect = 1,
  className,
  children,
  disabled = false,
  uploadFile,
  triggerAriaLabel = "Upload image",
}: ImageUploadProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [isCropperOpen, setIsCropperOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadInProgressRef = useRef(false);

  const openFilePicker = useCallback(() => {
    if (!isUploading && !disabled) {
      fileInputRef.current?.click();
    }
  }, [isUploading, disabled]);

  const processFile = useCallback(async (file: File) => {
    const validation = validateImageFile(file);

    if (!validation.valid) {
      toast.error(invalidImageMessage(validation));

      return;
    }

    try {
      const dataUrl = await loadImageAsDataUrl(file);
      const loadValidation = await validateImageLoads(dataUrl);

      if (!loadValidation.valid) {
        toast.error(loadValidation.message || "Failed to load image");

        return;
      }

      const previewUrl = await createDownscaledPreview(dataUrl, 2048);

      setSelectedImage(previewUrl);
      setIsCropperOpen(true);

      if (file.size > MAX_FUNCTION_IMAGE_BYTES) {
        toast.info(
          `Large file (${formatFileSize(file.size)}) will be optimized on upload`,
        );
      }
    } catch {
      toast.error("Failed to read the image file");
    }
  }, []);

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];

      if (file) {
        runDetached(processFile(file));
      }

      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    },
    [processFile],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (!disabled && !isUploading) {
        setIsDragging(true);
      }
    },
    [disabled, isUploading],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);

      if (disabled || isUploading) {
        return;
      }

      const file = e.dataTransfer.files?.[0];

      if (file) {
        runDetached(processFile(file));
      }
    },
    [disabled, isUploading, processFile],
  );

  const handleCropComplete = useCallback(
    async (croppedBlob: Blob) => {
      if (uploadInProgressRef.current) {
        return;
      }

      uploadInProgressRef.current = true;

      setIsCropperOpen(false);
      setIsUploading(true);

      try {
        if (uploadFile) {
          const file = new File([croppedBlob], "photo.webp", {
            type: croppedBlob.type,
          });

          onChange(await uploadFile(file));
          toast.success("Image uploaded successfully");

          return;
        }

        let publicUrl: string;

        if (isCloudinaryEnabled) {
          // Upload to Cloudinary
          const cloudinaryData = await uploadToCloudinary(croppedBlob, {
            folder: path,
            purpose: bucket,
          });

          // No app serves this route (deleted with /signature in 217777eda).
          const metadataResponse = await ownApiFetch(
            "/api/upload/cloudinary/metadata",
            {
              method: "POST",
              body: JSON.stringify({
                cloudinaryData,
                options: {
                  purpose: bucket,
                  tenantId: undefined,
                },
              }),
              headers: {
                "Content-Type": "application/json",
              },
            },
          );

          if (!metadataResponse.ok) {
            console.error("Failed to save asset metadata");
            // The Cloudinary URL is still usable, so a failed save only logs.
          }

          publicUrl = cloudinaryData.secure_url;
        } else {
          publicUrl = await uploadWithBackendProcessing(
            croppedBlob,
            bucket,
            path,
          );
        }

        onChange(publicUrl);
        toast.success("Image uploaded successfully");
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : "Failed to upload image";

        console.error("Upload error:", error);
        toast.error(message);
      } finally {
        setIsUploading(false);
        setSelectedImage(null);
        uploadInProgressRef.current = false;
      }
    },
    [bucket, path, onChange, uploadFile],
  );

  const handleCancel = useCallback(() => {
    setIsCropperOpen(false);
    setSelectedImage(null);

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const acceptTypes = "image/jpeg,image/png,image/webp,image/gif";
  const isInteractive = !(disabled || isUploading);

  return (
    <div
      className={cn("relative", className)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        type="file"
        aria-label="Upload image file"
        ref={fileInputRef}
        className="hidden"
        accept={acceptTypes}
        onChange={handleFileSelect}
        disabled={disabled || isUploading}
      />

      {hasTriggerContent(children) ? (
        <ImageUploadCustomTrigger
          isInteractive={isInteractive}
          isDragging={isDragging}
          disabled={disabled}
          isUploading={isUploading}
          openFilePicker={openFilePicker}
          triggerAriaLabel={triggerAriaLabel}
        >
          {children}
        </ImageUploadCustomTrigger>
      ) : (
        <ImageUploadDefaultContent
          value={value}
          onRemove={onRemove}
          isUploading={isUploading}
          disabled={disabled}
          isDragging={isDragging}
          openFilePicker={openFilePicker}
        />
      )}

      {selectedImage && (
        <ImageCropper
          image={selectedImage}
          aspect={aspect}
          open={isCropperOpen}
          onCropComplete={(croppedBlob) => {
            runDetached(handleCropComplete(croppedBlob));
          }}
          onCancel={handleCancel}
        />
      )}
    </div>
  );
}
