import test from 'node:test'
import assert from 'node:assert/strict'
import {
  VIDEO_TEMPLATES,
  comfyDimensions,
  isVideoAspect,
  isVideoProviderId,
  isVideoRoutePolicy,
  projectRootOfVideo,
  providerKindOf,
  videoDimensions,
  videoDirOf,
  videoFileStem,
  videoProjectRootOf,
  videoWorkspaceOf,
} from '../src/shared/video'
import { PONY_STEPS, buildPonyWorkflow } from '../src/main/video/providers/pony-workflow'
import { buildTokenPlanVideoRequest, tokenPlanBase, tokenPlanModel } from '../src/main/video/providers/wanxiang'
import {
  WORKFLOW_NODES,
  WORKFLOW_NODE_HEIGHT,
  WORKFLOW_NODE_WIDTH,
  clampWorkflowScale,
  defaultWorkflowPositions,
  fitWorkflowViewport,
  moveWorkflowNode,
  normalizeWorkflowPositions,
  workflowBounds,
  workflowEdgePath,
} from '../src/renderer/src/features/video/workflow/workflow-layout'
import {
  buildTemplateStoryboard,
  normalizeStoryboardDraft,
  parseJsonLoose,
  splitDurations,
} from '../src/main/video/storyboard'
import { substitutePlaceholders } from '../src/main/video/providers/comfyui'
import { renderPosterPng } from '../src/main/video/render/poster'
import { buildConcatArgs } from '../src/main/video/render/ffmpeg'

test('视频共享常量：Provider、模板、画幅与文件名校验', () => {
  assert.equal(isVideoProviderId('comfyui'), true)
  assert.equal(isVideoProviderId('kling'), true)
  assert.equal(isVideoProviderId('wanxiang'), true)
  assert.equal(isVideoProviderId('unknown'), false)
  assert.equal(isVideoProviderId('__proto__'), false)
  assert.equal(providerKindOf('comfyui'), 'local')
  assert.equal(providerKindOf('ollama'), 'local')
  assert.equal(providerKindOf('kling'), 'cloud')
  assert.equal(providerKindOf('jimeng'), 'cloud')
  assert.equal(providerKindOf('wanxiang'), 'cloud')
  assert.equal(isVideoRoutePolicy('local-first'), true)
  assert.equal(isVideoRoutePolicy('random'), false)
  assert.equal(isVideoAspect('9:16'), true)
  assert.equal(isVideoAspect('4:3'), false)
  assert.deepEqual(videoDimensions('16:9'), { width: 1280, height: 720 })
  assert.deepEqual(videoDimensions('9:16'), { width: 720, height: 1280 })
  assert.deepEqual(videoDimensions('1:1'), { width: 720, height: 720 })
  assert.equal(videoFileStem(' 山野咖啡 / 45s:*? '), '山野咖啡-45s')
  assert.equal(videoFileStem('...'), 'video')
  assert.ok(VIDEO_TEMPLATES.length >= 6)
  assert.equal(new Set(VIDEO_TEMPLATES.map((item) => item.id)).size, VIDEO_TEMPLATES.length)
})

test('视频目录与设计目录同级：项目根/video，且从 design 或 video 子目录回到项目根', () => {
  assert.equal(videoDirOf('D:\\project\\demo'), 'D:\\project\\demo\\video')
  assert.equal(projectRootOfVideo('D:\\project\\demo\\video'), 'D:\\project\\demo')
  assert.equal(projectRootOfVideo('D:\\project\\demo\\design'), 'D:\\project\\demo\\design')
  assert.equal(videoProjectRootOf('D:\\project\\demo'), 'D:\\project\\demo')
  assert.equal(videoProjectRootOf('D:\\project\\demo\\design'), 'D:\\project\\demo')
  assert.equal(videoProjectRootOf('D:\\project\\demo\\video'), 'D:\\project\\demo')
  assert.equal(videoProjectRootOf('D:\\project\\demo\\design\\'), 'D:\\project\\demo')
  assert.equal(videoProjectRootOf('D:\\project\\demo\\design-tool'), 'D:\\project\\demo\\design-tool')
  assert.equal(videoWorkspaceOf('D:\\project\\demo'), 'D:\\project\\demo\\video')
  assert.equal(videoWorkspaceOf('D:\\project\\demo\\design'), 'D:\\project\\demo\\video')
  assert.equal(videoWorkspaceOf('D:\\project\\demo\\video'), 'D:\\project\\demo\\video')
  assert.equal(videoWorkspaceOf('D:\\project\\demo\\video\\'), 'D:\\project\\demo\\video')
})

test('ComfyUI / Pony XL 使用 1024 级 SDXL 安全尺寸', () => {
  assert.deepEqual(comfyDimensions('16:9'), { width: 1344, height: 768 })
  assert.deepEqual(comfyDimensions('9:16'), { width: 768, height: 1344 })
  assert.deepEqual(comfyDimensions('1:1'), { width: 1024, height: 1024 })
})

test('Pony 低显存工作流：单 KSampler、20 步、clip skip 2、Pony 质量标签与占位符', () => {
  const workflow = JSON.parse(buildPonyWorkflow()) as Record<string, { class_type: string; inputs: Record<string, unknown> }>
  assert.equal(PONY_STEPS, 20)
  assert.equal(Object.values(workflow).filter((node) => node.class_type === 'KSampler').length, 1)
  const sampler = workflow['3']
  assert.equal(sampler.inputs.steps, 20)
  assert.equal(sampler.inputs.sampler_name, 'euler_ancestral')
  assert.equal(sampler.inputs.seed, '{{seed}}')
  assert.equal((workflow['4'].inputs.ckpt_name as string), '{{model}}')
  assert.equal(workflow['5'].inputs.width, '{{width}}')
  assert.equal(workflow['5'].inputs.height, '{{height}}')
  assert.ok((workflow['6'].inputs.text as string).includes('score_9'))
  assert.ok((workflow['6'].inputs.text as string).includes('{{prompt}}'))
  assert.ok((workflow['6'].inputs.text as string).includes('source_anime'))
  assert.ok((workflow['7'].inputs.text as string).includes('{{negative_prompt}}'))
  assert.equal(workflow['11'].inputs.stop_at_clip_layer, -2)
})

test('本地模板分镜：镜头数与目标时长严格对应', () => {
  const draft = buildTemplateStoryboard({
    topic: '山野咖啡',
    style: '自然 · 温暖',
    targetDuration: 45,
    aspect: '16:9',
    shotCount: 12,
  })
  assert.equal(draft.source, 'template')
  assert.equal(draft.shots.length, 12)
  const total = draft.shots.reduce((sum, shot) => sum + shot.durationSec, 0)
  assert.ok(Math.abs(total - 45) < 0.11, `total=${total}`)
  assert.ok(draft.shots[0].prompt.includes('山野咖啡'))
  assert.ok(draft.shots[0].prompt.includes('自然 · 温暖'))
  assert.ok(draft.shots.every((shot) => shot.durationSec >= 0.5 && shot.negativePrompt))
})

test('时长拆分与 JSON 宽松解析', () => {
  const durations = splitDurations(30, 7)
  assert.equal(durations.length, 7)
  assert.ok(Math.abs(durations.reduce((sum, value) => sum + value, 0) - 30) < 0.11)
  assert.deepEqual(splitDurations(5, 1), [5])

  assert.deepEqual(parseJsonLoose('```json\n{"shots":[{"title":"a"}]}\n```'), { shots: [{ title: 'a' }] })
  assert.deepEqual(parseJsonLoose('说明文字 {"shots":[]} 结尾'), { shots: [] })
  assert.equal(parseJsonLoose('not json'), null)
})

test('模型分镜收敛：坏字段用模板兜底，少镜头补足，时长统一重排', () => {
  const input = { topic: '新品口播', style: '清爽', targetDuration: 20, aspect: '9:16' as const, shotCount: 5 }
  const draft = normalizeStoryboardDraft({ shots: [{ title: '只有一镜', prompt: '杯中冰块', durationSec: 999 }] }, input)
  assert.ok(draft)
  assert.equal(draft?.source, 'ollama')
  assert.equal(draft?.shots.length, 3)
  const total = (draft?.shots ?? []).reduce((sum, shot) => sum + shot.durationSec, 0)
  assert.ok(Math.abs(total - 20) < 0.11, `total=${total}`)
  assert.equal(draft?.shots[0].title, '只有一镜')
  assert.ok(draft?.shots[0].prompt.includes('新品口播'))
  assert.ok(draft?.shots[0].prompt.includes('杯中冰块'))
  assert.equal(normalizeStoryboardDraft({ nope: true }, input), null)
  assert.equal(normalizeStoryboardDraft([], input), null)
})

test('工作流画布：默认布局可适应、节点移动会更新动态连线、位置可归一化', () => {
  const positions = defaultWorkflowPositions()
  assert.equal(WORKFLOW_NODES.length, 9)
  const bounds = workflowBounds(positions)
  assert.equal(bounds.width, 796)
  assert.equal(bounds.height, 434)
  assert.equal(WORKFLOW_NODE_WIDTH, 176)
  assert.equal(WORKFLOW_NODE_HEIGHT, 86)
  const fit = fitWorkflowViewport(900, 700, positions)
  assert.ok(fit.scale >= 0.45 && fit.scale <= 1.8)
  const centerX = fit.x + ((bounds.minX + bounds.maxX) / 2) * fit.scale
  const centerY = fit.y + ((bounds.minY + bounds.maxY) / 2) * fit.scale
  assert.ok(Math.abs(centerX - 450) < 1)
  assert.ok(Math.abs(centerY - 368) < 1)

  const path = workflowEdgePath('主题与脚本', '剧本拆解', positions)
  assert.ok(path.startsWith('M'))
  const moved = moveWorkflowNode(positions, '剧本拆解', 520, 120)
  assert.equal(moved['剧本拆解'].x, 520)
  assert.equal(moved['分镜设计'].x, positions['分镜设计'].x)
  assert.notEqual(workflowEdgePath('主题与脚本', '剧本拆解', moved), path)
  assert.ok(workflowEdgePath('剧本拆解', '分镜设计', positions).includes('C'))

  const normalized = normalizeWorkflowPositions({ '主题与脚本': { x: 10, y: 20 }, '不存在': { x: 1, y: 2 } })
  assert.deepEqual(normalized['主题与脚本'], { x: 10, y: 20 })
  assert.deepEqual(normalized['分镜设计'], positions['分镜设计'])
  assert.equal(clampWorkflowScale(99), 1.8)
  assert.equal(clampWorkflowScale(0.01), 0.45)
  assert.equal(WORKFLOW_NODE_HEIGHT > 0 && WORKFLOW_NODE_WIDTH > 0, true)
})

test('Token Plan 万相请求：模型可配置、时长限制在 3–15 秒、不携带密钥', () => {
  const input = {
    shotId: 'shot-1', title: '樱花', prompt: '樱花树下的少女，微风吹动花瓣', negativePrompt: '低清',
    durationSec: 3.5, aspect: '16:9' as const, resolution: '1280x720', width: 1280, height: 720, seed: 42, model: 'wan3.0-video',
  }
  const request = buildTokenPlanVideoRequest(input, 'wan3.0-video') as {
    model: string
    input: { prompt: string }
    parameters: { resolution: string; ratio: string; duration: number }
  }
  assert.equal(request.model, 'wan3.0-video')
  assert.equal(request.input.prompt, input.prompt)
  assert.deepEqual(request.parameters, { resolution: '720P', ratio: '16:9', duration: 4 })
  assert.equal(JSON.stringify(request).includes('sk-'), false)
  assert.equal(buildTokenPlanVideoRequest({ ...input, aspect: '9:16', durationSec: 99 }, 'happyhorse-1.1-t2v').parameters instanceof Object, true)
  const long = buildTokenPlanVideoRequest({ ...input, durationSec: 99 }, 'wan3.0-video') as { parameters: { duration: number } }
  assert.equal(long.parameters.duration, 15)
  assert.equal(tokenPlanBase('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/'), 'https://token-plan.cn-beijing.maas.aliyuncs.com')
  assert.equal(tokenPlanBase('https://token-plan.cn-beijing.maas.aliyuncs.com'), 'https://token-plan.cn-beijing.maas.aliyuncs.com')
  assert.equal(tokenPlanModel('  '), 'wan3.0-video')
})

test('ComfyUI 占位符保持数字类型且不破坏未知占位符', () => {
  const vars = { prompt: '雪山，晨光', width: 1280, height: 720, seed: 42 }
  const replaced = substitutePlaceholders({
    '3': {
      inputs: {
        text: '{{prompt}}，超清',
        width: '{{width}}',
        height: '{{height}}',
        seed: '{{seed}}',
        missing: '{{unknown}}',
        nested: ['{{prompt}}', { n: '{{seed}}' }],
      },
    },
  }, vars)
  assert.deepEqual(replaced, {
    '3': {
      inputs: {
        text: '雪山，晨光，超清',
        width: 1280,
        height: 720,
        seed: 42,
        missing: '{{unknown}}',
        nested: ['雪山，晨光', { n: 42 }],
      },
    },
  })
})

test('内置占位首帧 PNG 有效且带目标尺寸', () => {
  const png = renderPosterPng(320, 180, 7)
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(png.readUInt32BE(16), 320)
  assert.equal(png.readUInt32BE(20), 180)
})

test('FFmpeg 导出参数：逐输入归一化后 concat，支持不同来源片段', () => {
  const args = buildConcatArgs(
    ['C:\\video\\a.mp4', 'C:\\video\\b.mp4'],
    'C:\\video\\out.mp4',
    { width: 720, height: 1280, fps: 30 },
  )
  assert.equal(args.filter((item) => item === '-i').length, 2)
  assert.equal(args[args.length - 1], 'C:\\video\\out.mp4')
  const filterIndex = args.indexOf('-filter_complex')
  assert.ok(filterIndex > 0)
  const filter = args[filterIndex + 1]
  assert.equal((filter.match(/scale=720:1280:force_original_aspect_ratio=decrease/g) ?? []).length, 2)
  // fps 和 format 之间现在还有 setpts（以及给定时长时的 tpad/trim），分开断言。
  assert.equal((filter.match(/fps=30/g) ?? []).length, 2)
  assert.equal((filter.match(/setpts=PTS-STARTPTS/g) ?? []).length, 2)
  assert.equal((filter.match(/format=yuv420p/g) ?? []).length, 2)
  assert.ok(filter.includes('[v0][v1]concat=n=2:v=1:a=0[outv]'))
  assert.ok(args.includes('[outv]'))
  assert.ok(args.includes('libx264'))
  assert.ok(args.includes('-an'))
  assert.throws(() => buildConcatArgs([], 'out.mp4', { width: 1, height: 1, fps: 30 }), /没有可导出的镜头素材/)
})
