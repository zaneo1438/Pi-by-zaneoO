export interface ParsedUserAttachment {
  kind: "document" | "file";
  name: string;
  info: string;
  lang: string;
  content: string;
}

export interface ParsedUserMessage {
  text: string;
  attachments: ParsedUserAttachment[];
}

interface AttachmentHeader {
  kind: "document" | "file";
  nameInfo: string;
  headerStart: number;
  contentStart: number;
}

/**
 * Parse attachment blocks appended by Composer:
 *   【附件文档：<文件名>（<信息>）】\n<正文内容>
 *   【附件文件：<文件名>】\n```<后缀>\n<正文内容>\n```
 * Supports variable-length backtick fences (3+ ticks) so markdown files
 * containing nested code blocks are never truncated prematurely.
 */
export function parseUserMessageAttachments(raw: string): ParsedUserMessage {
  if (!raw) return { text: raw, attachments: [] };

  const headerRegex = /(?:^|\r?\n)【附件(文档|文件)：([^\r\n]+?)】[ \t]*\r?\n/g;
  const headers: AttachmentHeader[] = [];
  let match: RegExpExecArray | null;

  while ((match = headerRegex.exec(raw)) !== null) {
    const full = match[0];
    const prefixLen = full.startsWith("\r\n") ? 2 : full.startsWith("\n") ? 1 : 0;
    headers.push({
      kind: match[1] === "文档" ? "document" : "file",
      nameInfo: match[2].trim(),
      headerStart: match.index + prefixLen,
      contentStart: match.index + full.length,
    });
  }

  if (headers.length === 0) return { text: raw, attachments: [] };

  const attachments: ParsedUserAttachment[] = [];

  for (let i = 0; i < headers.length; i += 1) {
    const header = headers[i];
    const nextStart = i + 1 < headers.length ? headers[i + 1].headerStart : raw.length;
    const rawRegion = raw.slice(header.contentStart, nextStart);
    const region = rawRegion.replace(/\r?\n+$/, "");

    let name = header.nameInfo;
    let info = "";
    let lang = "";
    let content = region;

    if (header.kind === "document") {
      const nameMatch = /^(.*)（([^（）]*)）$/.exec(header.nameInfo);
      if (nameMatch) {
        name = nameMatch[1];
        info = nameMatch[2];
      }
    } else {
      const fenceOpen = /^(`{3,})([^\r\n]*)\r?\n/.exec(region);
      if (fenceOpen) {
        const ticks = fenceOpen[1];
        lang = fenceOpen[2].trim();
        const afterOpen = region.slice(fenceOpen[0].length);
        const closeEndRe = new RegExp(`\\r?\\n${ticks}[ \\t]*$`);
        const fenceClose = closeEndRe.exec(afterOpen);
        if (fenceClose) {
          content = afterOpen.slice(0, fenceClose.index);
        } else {
          const anyCloseRe = new RegExp(`\\r?\\n${ticks}[ \\t]*(?=\\r?\\n|$)`);
          const anyClose = anyCloseRe.exec(afterOpen);
          content = anyClose ? afterOpen.slice(0, anyClose.index) : afterOpen;
        }
      } else {
        content = region;
      }
    }

    attachments.push({
      kind: header.kind,
      name: name.trim() || "未命名附件",
      info: info.trim(),
      lang: lang.trim(),
      content,
    });
  }

  return {
    text: raw.slice(0, headers[0].headerStart).trim(),
    attachments,
  };
}
