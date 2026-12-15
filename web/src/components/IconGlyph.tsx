import {
  Bot,
  Clapperboard,
  FileText,
  Film,
  Folder,
  Lightbulb,
  Mic,
  Sparkles,
  Table2,
  Video,
} from "lucide-react";

export function IconGlyph({
  name,
  className = "w-4 h-4",
}: {
  name?: string;
  className?: string;
}) {
  switch (name) {
    case "film":
      return <Film className={className} />;
    case "video":
      return <Video className={className} />;
    case "clapperboard":
      return <Clapperboard className={className} />;
    case "lightbulb":
      return <Lightbulb className={className} />;
    case "bot":
      return <Bot className={className} />;
    case "mic":
      return <Mic className={className} />;
    case "sparkles":
      return <Sparkles className={className} />;
    case "folder":
      return <Folder className={className} />;
    case "table":
      return <Table2 className={className} />;
    default:
      return <FileText className={className} />;
  }
}

export const ICON_CHOICES = [
  { id: "film", label: "Film" },
  { id: "file-text", label: "Doc" },
  { id: "lightbulb", label: "Idea" },
  { id: "bot", label: "Agent" },
  { id: "video", label: "Video" },
  { id: "clapperboard", label: "Reel" },
  { id: "mic", label: "Audio" },
  { id: "sparkles", label: "Hook" },
  { id: "table", label: "Table" },
];
