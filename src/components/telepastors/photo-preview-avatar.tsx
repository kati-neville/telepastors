"use client";

import { useState } from "react";
import { Download, Expand, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { downloadProfilePhoto } from "@/lib/profile/photo-download";
import { cn } from "@/lib/utils";

type PhotoPreviewAvatarProps = {
  name: string;
  photoUrl: string;
  initials: string;
  size: "sm" | "default" | "lg";
  sizeClassName: string;
  className?: string;
};

/**
 * An avatar that opens the full photo when clicked, with a download button.
 * Safe inside a link (e.g. member cards): clicks never reach the link.
 */
export function PhotoPreviewAvatar({
  name,
  photoUrl,
  initials,
  size,
  sizeClassName,
  className,
}: PhotoPreviewAvatarProps) {
  const [open, setOpen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const handleDownload = async () => {
    if (isDownloading) return;
    setIsDownloading(true);
    try {
      await downloadProfilePhoto(photoUrl, name);
    } catch {
      toast.error("Unable to download photo.");
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    // React events from the dialog's portal bubble through here; stop them so
    // a surrounding link doesn't navigate.
    <span
      className={cn("relative inline-flex shrink-0", sizeClassName, className)}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        aria-label={`View ${name}'s photo`}
        title="View photo"
        className="group/photo relative size-full cursor-zoom-in rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
      >
        <Avatar
          size={size}
          className="size-full transition-shadow group-hover/photo:ring-2 group-hover/photo:ring-primary/40"
        >
          <AvatarImage src={photoUrl} alt={name} />
          <AvatarFallback>{initials}</AvatarFallback>
        </Avatar>
        {size !== "sm" ? (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover/photo:opacity-100 group-focus-visible/photo:opacity-100">
            <Expand className="size-4" />
          </span>
        ) : null}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>Profile photo</DialogDescription>
          </DialogHeader>
          <div className="overflow-hidden rounded-lg bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element -- storage URL, shown at natural size */}
            <img
              src={photoUrl}
              alt={`${name}'s profile photo`}
              className="mx-auto max-h-[65vh] w-full object-contain"
            />
          </div>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
            <Button
              type="button"
              disabled={isDownloading}
              onClick={handleDownload}
            >
              {isDownloading ? <Loader2 className="animate-spin" /> : <Download />}
              Download
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </span>
  );
}
