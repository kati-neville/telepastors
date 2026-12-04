"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { downloadProfilePhoto } from "@/lib/profile/photo-download";
import { cn } from "@/lib/utils";

type PhotoDownloadButtonProps = {
  photoUrl: string;
  name: string;
  className?: string;
};

export function PhotoDownloadButton({
  photoUrl,
  name,
  className,
}: PhotoDownloadButtonProps) {
  const [isDownloading, setIsDownloading] = useState(false);

  const handleDownload = async (
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();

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
    <Button
      type="button"
      variant="secondary"
      size="icon-xs"
      aria-label={`Download ${name}'s photo`}
      title="Download photo"
      className={cn(
        "absolute -right-1 -bottom-1 z-10 rounded-full border border-border bg-background shadow-sm",
        className,
      )}
      disabled={isDownloading}
      onClick={handleDownload}
    >
      {isDownloading ? (
        <Loader2 className="size-3 animate-spin" />
      ) : (
        <Download className="size-3" />
      )}
    </Button>
  );
}
