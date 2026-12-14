"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@asym/ui/components/shadcn/dialog";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, X } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";

import type { MediaItem } from "@asym/database/types";

interface NewPostDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function NewPostDialog({ open, onOpenChange }: NewPostDialogProps) {
  const [content, setContent] = useState("");
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const queryClient = useQueryClient();

  const revokeAllPreviewUrls = useCallback(() => {
    previewUrlsRef.current.forEach((previewUrl) => {
      URL.revokeObjectURL(previewUrl);
    });
    previewUrlsRef.current.clear();
  }, []);

  useEffect(
    () => () => {
      revokeAllPreviewUrls();
    },
    [revokeAllPreviewUrls],
  );

  const createPost = useMutation({
    mutationFn: async (data: {
      content: string;
      media: MediaItem[];
    }): Promise<void> => {
      const res = await ownApiFetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });

      if (!res.ok) {
        throw new Error("Failed to create post");
      }

      await res.json().catch(() => null);
    },
    onSuccess: () => {
      queryClient
        .invalidateQueries({ queryKey: ["posts"] })
        .catch(() => undefined);
      handleClose();
    },
  });

  const handleClose = () => {
    revokeAllPreviewUrls();
    setContent("");
    setMedia([]);
    setPreviews([]);
    onOpenChange(false);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];

    if (files.length === 0) {
      return;
    }

    files.forEach((file) => {
      const isVideo = file.type.startsWith("video/");
      // Every URL is tracked in previewUrlsRef and revoked on remove, close,
      // and unmount (revokeAllPreviewUrls); the linter cannot follow the Set.
      // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke
      const url = URL.createObjectURL(file);

      previewUrlsRef.current.add(url);
      setPreviews((prev) => [...prev, url]);
      setMedia((prev) => [...prev, { url, type: isVideo ? "video" : "image" }]);
    });

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const removeMedia = (index: number) => {
    const preview = previews[index];

    if (preview) {
      URL.revokeObjectURL(preview);
      previewUrlsRef.current.delete(preview);
    }

    setPreviews((prev) => prev.filter((_, i) => i !== index));
    setMedia((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = () => {
    if (!content.trim()) {
      return;
    }

    createPost.mutate({ content: content.trim(), media });
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create Post</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Share an update with your supporters..."
            rows={4}
            aria-label="Post content"
          />

          {previews.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              {previews.map((preview, index) => (
                <div
                  key={preview}
                  className="relative aspect-square overflow-hidden rounded-lg"
                >
                  {media[index]?.type === "video" ? (
                    <video
                      src={preview}
                      className="size-full object-cover"
                      aria-label={`Video preview ${index + 1}`}
                    >
                      <track kind="captions" />
                    </video>
                  ) : (
                    <Image
                      src={preview}
                      alt={`Preview ${index + 1}`}
                      fill
                      className="object-cover"
                      sizes="(max-width: 768px) 50vw, 240px"
                    />
                  )}
                  <Button
                    variant="secondary"
                    size="icon-sm"
                    className="absolute right-1 top-1"
                    onClick={() => removeMedia(index)}
                    aria-label={`Remove media ${index + 1}`}
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              onChange={handleFileChange}
              className="hidden"
              aria-label="Upload media"
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus className="mr-2 size-4" />
              Add Media
            </Button>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>
            Cancel
          </Button>
          <Button
            focusableWhenDisabled={createPost.isPending}
            onClick={handleSubmit}
            disabled={!content.trim() || createPost.isPending}
          >
            {createPost.isPending && <Spinner className="mr-2 size-4" />}
            Post
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
