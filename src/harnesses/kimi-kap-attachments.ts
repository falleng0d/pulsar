import { readUploadedImage } from "../read-upload-image.ts";
import type { UploadedImage } from "../upload-images.ts";

type KimiPromptBlock =
	| { type: "text"; text: string }
	| {
			type: "image";
			source: { kind: "base64"; media_type: string; data: string };
	  };

/** KAP accepts the same verified image bytes in root and child prompts. */
export async function kimiKapPrompt(
	text: string,
	images?: UploadedImage[],
): Promise<KimiPromptBlock[]> {
	const blocks: KimiPromptBlock[] = [{ type: "text", text }];
	for (const image of images ?? []) {
		const { mimeType, data } = await readUploadedImage(image);
		blocks.push({
			type: "image",
			source: { kind: "base64", media_type: mimeType, data },
		});
	}
	return blocks;
}
