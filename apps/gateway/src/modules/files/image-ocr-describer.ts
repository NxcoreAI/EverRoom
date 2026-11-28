import type { LocalOcr } from "../../infrastructure/local-ocr.js";
import { extensionOfMime, isOcrableImage, mimeOfPath } from "../document-understanding/readers/ooxml.js";
import { recognizeFigure } from "../document-understanding/readers/image.js";
import { ReaderBuilder } from "../document-understanding/readers/builder.js";
import { IMAGE_DESCRIPTION_PENDING, type ImageDescriber, type ImageDescribeOutcome } from "./image-describe.js";

/**
 * 图片的正文：云端视觉模型没开、没配或者调用失败时，用随包的本机文字识别。
 * 识别出来的字就是这张图给助手读的正文。模型给了描述的照旧用描述。
 */
export function withLocalOcrDescriber(inner: ImageDescriber, ocr: LocalOcr | null): ImageDescriber {
  if (!ocr) return inner;
  return {
    async describe(input: { buffer: Buffer; filename: string; capturedAt: Date }): Promise<ImageDescribeOutcome> {
      const outcome = await inner.describe(input);
      if (!outcome.markdown.includes(IMAGE_DESCRIPTION_PENDING)) return outcome;
      const mime = mimeOfPath(input.filename);
      if (!isOcrableImage(mime)) return outcome;
      try {
        const builder = new ReaderBuilder();
        const reading = await recognizeFigure(ocr, input.buffer, extensionOfMime(mime), {
          key: "image", pageNo: 1, pageBox: "image", caption: null,
        }, builder, -1);
        if (reading.characters === 0) return outcome;
        const { markdown } = builder.finalize();
        return { dataType: "image", title: outcome.title, markdown: `# ${input.filename}\n\n${markdown}` };
      } catch {
        return outcome;
      }
    },
  };
}
