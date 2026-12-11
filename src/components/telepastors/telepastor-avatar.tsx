import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { PhotoPreviewAvatar } from "@/components/telepastors/photo-preview-avatar";

type TelepastorAvatarProps = {
  name: string;
  photoUrl?: string | null;
  size?: "sm" | "default" | "lg";
  className?: string;
  /** Click to preview the photo, with a download button. */
  downloadable?: boolean;
};

const AVATAR_SIZE_CLASS = {
  sm: "size-6",
  default: "size-8",
  lg: "size-10",
} as const;

function getInitials(name: string) {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export function TelepastorAvatar({
  name,
  photoUrl,
  size = "default",
  className,
  downloadable = false,
}: TelepastorAvatarProps) {
  const showDownload = downloadable && Boolean(photoUrl);

  if (!showDownload) {
    return (
      <Avatar size={size} className={className}>
        {photoUrl ? <AvatarImage src={photoUrl} alt={name} /> : null}
        <AvatarFallback>{getInitials(name)}</AvatarFallback>
      </Avatar>
    );
  }

  return (
    <PhotoPreviewAvatar
      name={name}
      photoUrl={photoUrl!}
      initials={getInitials(name)}
      size={size}
      sizeClassName={AVATAR_SIZE_CLASS[size]}
      className={className}
    />
  );
}
