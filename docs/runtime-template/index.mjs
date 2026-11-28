// 本地运行时垫片：插件 import 这个文件，裸名解析从本目录发生，
// 所以 transformer 那一堆依赖永远不会进插件包。
export * from '@huggingface/transformers'
