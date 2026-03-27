import type { Message } from '@dialocus/shared'

export interface ChatRequest {
  messages: Message[]
  systemPrompt?: string
}

export interface CodeAgentRequest {
  messages: Message[]
  systemPrompt?: string
  workingDirectory: string
}

export interface StreamChunk {
  type: 'text' | 'error' | 'done'
  content: string
}

export interface ChatProvider {
  name: string
  chat(request: ChatRequest): AsyncIterable<StreamChunk>
  codeAgent(request: CodeAgentRequest): AsyncIterable<StreamChunk>
}
