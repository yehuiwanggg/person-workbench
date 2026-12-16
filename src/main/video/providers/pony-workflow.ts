/**
 * Pony Diffusion V6 XL 的 8GB 显存友好工作流：
 * 只跑一次 KSampler（20 步、euler_ancestral、clip skip 2），尺寸由服务按 1024 级 SDXL 桶传入；
 * 不做二次放大/重绘，避免 8GB 显存与 16GB 内存被拉满。
 * 正/负面提示词直接带 Pony 质量标签，镜头提示词作为风格与内容主体接在后面。
 */
export const PONY_STEPS = 20

export function buildPonyWorkflow(): string {
  const workflow = {
    '3': {
      inputs: {
        seed: '{{seed}}',
        steps: PONY_STEPS,
        cfg: 6.5,
        sampler_name: 'euler_ancestral',
        scheduler: 'normal',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
      class_type: 'KSampler',
    },
    '4': { inputs: { ckpt_name: '{{model}}' }, class_type: 'CheckpointLoaderSimple' },
    '5': { inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 }, class_type: 'EmptyLatentImage' },
    '6': {
      inputs: {
        text: 'score_9, score_8_up, score_7_up, score_6_up, source_anime, anime style, masterpiece, best quality, detailed illustration, {{prompt}}',
        clip: ['11', 0],
      },
      class_type: 'CLIPTextEncode',
    },
    '7': {
      inputs: {
        text: 'score_1, score_2, score_3, score_4, score_5, score_6, source_pony, source_furry, blurry, low quality, worst quality, text, watermark, bad anatomy, bad hands, extra fingers, missing fingers, {{negative_prompt}}',
        clip: ['11', 0],
      },
      class_type: 'CLIPTextEncode',
    },
    '8': { inputs: { samples: ['3', 0], vae: ['4', 2] }, class_type: 'VAEDecode' },
    '9': { inputs: { filename_prefix: 'PW_Pony', images: ['8', 0] }, class_type: 'SaveImage' },
    '11': { inputs: { stop_at_clip_layer: -2, clip: ['4', 1] }, class_type: 'CLIPSetLastLayer' },
  }
  return JSON.stringify(workflow, null, 2)
}
