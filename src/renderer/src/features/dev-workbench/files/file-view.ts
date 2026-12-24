/** 文件预览的可选视图；单独放纯类型文件，方便共享逻辑和单测在 node 环境引用。 */
export type FileView =
  | 'text'
  | 'hex'
  | 'image'
  | 'pdf'
  | 'media'
  | 'table'
  | 'tree'
  | 'html'
  | 'docx'
  | 'xlsx'
