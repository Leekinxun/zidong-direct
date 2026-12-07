package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

type ToolDefinition struct {
	Name        string                 `json:"name"`
	Description string                 `json:"description"`
	Parameters  map[string]interface{} `json:"parameters"`
}

type ToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"` // JSON object string
}

type Message struct {
	Role       string     `json:"role"` // "system" | "user" | "assistant" | "tool"
	Content    string     `json:"content"`
	ToolCalls  []ToolCall `json:"toolCalls,omitempty"`
	ToolCallID string     `json:"toolCallId,omitempty"`
	Name       string     `json:"name,omitempty"`
}

type Usage struct {
	PromptTokens     int `json:"promptTokens"`
	CompletionTokens int `json:"completionTokens"`
	TotalTokens      int `json:"totalTokens"`
}

type StreamCallbacks struct {
	OnThinking func(delta string)
	OnText     func(delta string)
	OnNotice   func(msg string)
}

type StreamResult struct {
	Content   string
	Thinking  string
	ToolCalls []ToolCall
	Usage     Usage
}

var httpClient = &http.Client{
	Timeout: 0, // Context handles cancellation / timeout for long SSE streams
}

func resolveOpenAIEndpoint(baseURL, suffix string) string {
	u := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(u, suffix) {
		return u
	}
	if strings.HasSuffix(u, "/chat/completions") && suffix == "/models" {
		return strings.TrimSuffix(u, "/chat/completions") + "/models"
	}
	return u + suffix
}

// ListModels fetches available model IDs from an OpenAI-compatible (including vLLM/Ollama), Claude, or Gemini endpoint.
func ListModels(ctx context.Context, cfg ProviderConfig) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	var url string
	switch cfg.Protocol {
	case "gemini":
		base := strings.TrimRight(cfg.BaseURL, "/")
		if !strings.Contains(base, "/v1beta") {
			base += "/v1beta"
		}
		url = base + "/models"
		if cfg.APIKey != "" {
			url += "?key=" + cfg.APIKey
		}
	default:
		url = resolveOpenAIEndpoint(cfg.BaseURL, "/models")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if cfg.APIKey != "" {
		switch cfg.Protocol {
		case "claude":
			req.Header.Set("x-api-key", cfg.APIKey)
			req.Header.Set("anthropic-version", "2023-06-01")
		case "gemini":
			// passed in query
		default:
			req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		}
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("无法连接到模型服务 %s: %w", url, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("模型列表请求失败 (HTTP %d): %s", resp.StatusCode, truncateError(string(body)))
	}

	if cfg.Protocol == "gemini" {
		var payload struct {
			Models []struct {
				Name string `json:"name"`
			} `json:"models"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return nil, fmt.Errorf("解析 Gemini 模型列表失败: %w", err)
		}
		models := make([]string, 0, len(payload.Models))
		for _, m := range payload.Models {
			name := strings.TrimPrefix(m.Name, "models/")
			if name != "" {
				models = append(models, name)
			}
		}
		sort.Strings(models)
		return models, nil
	}

	var payload struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			Name string `json:"name"`
			ID   string `json:"id"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, fmt.Errorf("解析模型列表失败: %w", err)
	}

	seen := make(map[string]bool)
	models := make([]string, 0, len(payload.Data)+len(payload.Models))
	for _, m := range payload.Data {
		if m.ID != "" && !seen[m.ID] {
			seen[m.ID] = true
			models = append(models, m.ID)
		}
	}
	for _, m := range payload.Models {
		id := m.ID
		if id == "" {
			id = m.Name
		}
		if id != "" && !seen[id] {
			seen[id] = true
			models = append(models, id)
		}
	}
	sort.Strings(models)
	return models, nil
}

// TestConnection verifies the provider responds to a lightweight prompt and measures latency.
func TestConnection(ctx context.Context, cfg ProviderConfig) (int64, string, error) {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	testCfg := cfg
	testCfg.MaxTokens = 32
	start := time.Now()
	res, err := StreamChat(ctx, testCfg, []Message{
		{Role: "user", Content: "Reply with OK"},
	}, nil, StreamCallbacks{})
	latencyMs := time.Since(start).Milliseconds()
	if err != nil {
		return latencyMs, "", err
	}
	reply := strings.TrimSpace(res.Content)
	if reply == "" && res.Thinking != "" {
		reply = "OK (thinking)"
	}
	if len(reply) > 120 {
		reply = reply[:120] + "..."
	}
	return latencyMs, reply, nil
}

// StreamChat performs a single streaming LLM turn supporting tool calls across OpenAI/vLLM, Claude, and Gemini.
func StreamChat(ctx context.Context, cfg ProviderConfig, messages []Message, tools []ToolDefinition, cb StreamCallbacks) (StreamResult, error) {
	switch cfg.Protocol {
	case "claude":
		return streamAnthropic(ctx, cfg, messages, tools, cb)
	case "gemini":
		return streamGemini(ctx, cfg, messages, tools, cb)
	default:
		res, err := streamOpenAI(ctx, cfg, messages, tools, cb)
		if err != nil && len(tools) > 0 && isToolChoiceUnsupportedError(err.Error()) {
			if cb.OnNotice != nil {
				cb.OnNotice("当前 vLLM 服务未启用 --enable-auto-tool-choice，已自动降级为纯对话模式（MiniMax-M2.5 建议启动参数加入 --enable-auto-tool-choice --tool-call-parser minimax_m2）。")
			}
			return streamOpenAI(ctx, cfg, messages, nil, cb)
		}
		return res, err
	}
}

func isToolChoiceUnsupportedError(errMsg string) bool {
	lower := strings.ToLower(errMsg)
	return strings.Contains(lower, "auto-tool-choice") ||
		strings.Contains(lower, "tool-call-parser") ||
		strings.Contains(lower, "does not support tools") ||
		strings.Contains(lower, "tools is not supported")
}

// thinkTagSplitter extracts inline <think>...</think> segments emitted by vLLM / DeepSeek / Qwen models
// when the server does not separate reasoning_content.
type thinkTagSplitter struct {
	inThink bool
	pending string
	onThink func(string)
	onText  func(string)
}

func (s *thinkTagSplitter) Feed(chunk string) {
	s.pending += chunk
	for len(s.pending) > 0 {
		if !s.inThink {
			idx := strings.Index(s.pending, "<think>")
			if idx >= 0 {
				if idx > 0 {
					s.emitText(s.pending[:idx])
				}
				s.pending = s.pending[idx+len("<think>"):]
				s.inThink = true
				continue
			}
			// Keep up to 6 trailing bytes if they could be prefix of "<think>"
			keep := partialTagPrefixLen(s.pending, "<think>")
			if len(s.pending) > keep {
				s.emitText(s.pending[:len(s.pending)-keep])
				s.pending = s.pending[len(s.pending)-keep:]
			}
			return
		} else {
			idx := strings.Index(s.pending, "</think>")
			if idx >= 0 {
				if idx > 0 {
					s.emitThink(s.pending[:idx])
				}
				s.pending = s.pending[idx+len("</think>"):]
				s.inThink = false
				continue
			}
			keep := partialTagPrefixLen(s.pending, "</think>")
			if len(s.pending) > keep {
				s.emitThink(s.pending[:len(s.pending)-keep])
				s.pending = s.pending[len(s.pending)-keep:]
			}
			return
		}
	}
}

func (s *thinkTagSplitter) Flush() {
	if s.pending == "" {
		return
	}
	if s.inThink {
		s.emitThink(s.pending)
	} else {
		s.emitText(s.pending)
	}
	s.pending = ""
}

func (s *thinkTagSplitter) emitThink(t string) {
	if s.onThink != nil && t != "" {
		s.onThink(t)
	}
}

func (s *thinkTagSplitter) emitText(t string) {
	if s.onText != nil && t != "" {
		s.onText(t)
	}
}

func partialTagPrefixLen(s, tag string) int {
	max := len(tag) - 1
	if len(s) < max {
		max = len(s)
	}
	for n := max; n > 0; n-- {
		if strings.HasSuffix(s, tag[:n]) {
			return n
		}
	}
	return 0
}

func streamOpenAI(ctx context.Context, cfg ProviderConfig, messages []Message, tools []ToolDefinition, cb StreamCallbacks) (StreamResult, error) {
	oaiMsgs := make([]map[string]interface{}, 0, len(messages))
	for _, m := range messages {
		entry := map[string]interface{}{
			"role":    m.Role,
			"content": m.Content,
		}
		if len(m.ToolCalls) > 0 {
			tcs := make([]map[string]interface{}, 0, len(m.ToolCalls))
			for _, tc := range m.ToolCalls {
				args := tc.Arguments
				if strings.TrimSpace(args) == "" {
					args = "{}"
				}
				tcs = append(tcs, map[string]interface{}{
					"id":   tc.ID,
					"type": "function",
					"function": map[string]interface{}{
						"name":      tc.Name,
						"arguments": args,
					},
				})
			}
			entry["tool_calls"] = tcs
			if m.Content == "" {
				entry["content"] = nil
			}
		}
		if m.Role == "tool" {
			entry["tool_call_id"] = m.ToolCallID
			if m.Name != "" {
				entry["name"] = m.Name
			}
		}
		oaiMsgs = append(oaiMsgs, entry)
	}

	reqBody := map[string]interface{}{
		"model":    cfg.Model,
		"messages": oaiMsgs,
		"stream":   true,
	}
	if cfg.MaxTokens > 0 {
		reqBody["max_tokens"] = cfg.MaxTokens
	}
	if cfg.Temperature >= 0 {
		reqBody["temperature"] = cfg.Temperature
	}
	if len(tools) > 0 {
		oaiTools := make([]map[string]interface{}, 0, len(tools))
		for _, t := range tools {
			oaiTools = append(oaiTools, map[string]interface{}{
				"type": "function",
				"function": map[string]interface{}{
					"name":        t.Name,
					"description": t.Description,
					"parameters":  t.Parameters,
				},
			})
		}
		reqBody["tools"] = oaiTools
		reqBody["tool_choice"] = "auto"
	}

	rawReq, err := json.Marshal(reqBody)
	if err != nil {
		return StreamResult{}, err
	}

	endpoint := resolveOpenAIEndpoint(cfg.BaseURL, "/chat/completions")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(rawReq))
	if err != nil {
		return StreamResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return StreamResult{}, fmt.Errorf("请求模型接口失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		return StreamResult{}, fmt.Errorf("模型接口返回 HTTP %d: %s", resp.StatusCode, truncateError(string(body)))
	}

	var result StreamResult
	var contentBuf strings.Builder
	var thinkingBuf strings.Builder

	splitter := &thinkTagSplitter{
		onThink: func(d string) {
			thinkingBuf.WriteString(d)
			if cb.OnThinking != nil {
				cb.OnThinking(d)
			}
		},
		onText: func(d string) {
			contentBuf.WriteString(d)
			if cb.OnText != nil {
				cb.OnText(d)
			}
		},
	}

	type tcAcc struct {
		id   string
		name string
		args strings.Builder
	}
	toolMap := make(map[int]*tcAcc)
	toolIndices := make([]int, 0)

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "[DONE]" {
			break
		}

		var chunk struct {
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string `json:"reasoning"`
					ToolCalls        []struct {
						Index    int    `json:"index"`
						ID       string `json:"id"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
				TotalTokens      int `json:"total_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
			continue
		}
		if chunk.Usage != nil {
			result.Usage = Usage{
				PromptTokens:     chunk.Usage.PromptTokens,
				CompletionTokens: chunk.Usage.CompletionTokens,
				TotalTokens:      chunk.Usage.TotalTokens,
			}
		}
		if len(chunk.Choices) == 0 {
			continue
		}
		delta := chunk.Choices[0].Delta
		reasoning := delta.ReasoningContent
		if reasoning == "" {
			reasoning = delta.Reasoning
		}
		if reasoning != "" {
			thinkingBuf.WriteString(reasoning)
			if cb.OnThinking != nil {
				cb.OnThinking(reasoning)
			}
		}
		if delta.Content != "" {
			splitter.Feed(delta.Content)
		}
		for _, tc := range delta.ToolCalls {
			acc, exists := toolMap[tc.Index]
			if !exists {
				acc = &tcAcc{}
				toolMap[tc.Index] = acc
				toolIndices = append(toolIndices, tc.Index)
			}
			if tc.ID != "" {
				acc.id = tc.ID
			}
			if tc.Function.Name != "" {
				acc.name += tc.Function.Name
			}
			if tc.Function.Arguments != "" {
				acc.args.WriteString(tc.Function.Arguments)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		if ctx.Err() != nil {
			return StreamResult{}, ctx.Err()
		}
		return StreamResult{}, fmt.Errorf("读取流式响应失败: %w", err)
	}

	splitter.Flush()
	sort.Ints(toolIndices)
	for i, idx := range toolIndices {
		acc := toolMap[idx]
		id := acc.id
		if id == "" {
			id = fmt.Sprintf("call_%d_%d", time.Now().UnixNano(), i)
		}
		args := strings.TrimSpace(acc.args.String())
		if args == "" {
			args = "{}"
		}
		result.ToolCalls = append(result.ToolCalls, ToolCall{
			ID:        id,
			Name:      strings.TrimSpace(acc.name),
			Arguments: args,
		})
	}
	result.Content = contentBuf.String()
	result.Thinking = thinkingBuf.String()
	return result, nil
}

func streamAnthropic(ctx context.Context, cfg ProviderConfig, messages []Message, tools []ToolDefinition, cb StreamCallbacks) (StreamResult, error) {
	var systemPrompt string
	anthMsgs := make([]map[string]interface{}, 0, len(messages))
	for _, m := range messages {
		if m.Role == "system" {
			if systemPrompt != "" {
				systemPrompt += "\n\n"
			}
			systemPrompt += m.Content
			continue
		}
		if m.Role == "tool" {
			anthMsgs = append(anthMsgs, map[string]interface{}{
				"role": "user",
				"content": []map[string]interface{}{
					{
						"type":        "tool_result",
						"tool_use_id": m.ToolCallID,
						"content":     m.Content,
					},
				},
			})
			continue
		}
		if m.Role == "assistant" && len(m.ToolCalls) > 0 {
			blocks := make([]map[string]interface{}, 0, len(m.ToolCalls)+1)
			if m.Content != "" {
				blocks = append(blocks, map[string]interface{}{"type": "text", "text": m.Content})
			}
			for _, tc := range m.ToolCalls {
				var inputObj interface{}
				if err := json.Unmarshal([]byte(tc.Arguments), &inputObj); err != nil || inputObj == nil {
					inputObj = map[string]interface{}{}
				}
				blocks = append(blocks, map[string]interface{}{
					"type":  "tool_use",
					"id":    tc.ID,
					"name":  tc.Name,
					"input": inputObj,
				})
			}
			anthMsgs = append(anthMsgs, map[string]interface{}{
				"role":    "assistant",
				"content": blocks,
			})
			continue
		}
		anthMsgs = append(anthMsgs, map[string]interface{}{
			"role":    m.Role,
			"content": m.Content,
		})
	}

	maxTokens := cfg.MaxTokens
	if maxTokens <= 0 {
		maxTokens = 4096
	}
	reqBody := map[string]interface{}{
		"model":      cfg.Model,
		"max_tokens": maxTokens,
		"messages":   anthMsgs,
		"stream":     true,
	}
	if systemPrompt != "" {
		reqBody["system"] = systemPrompt
	}
	if len(tools) > 0 {
		anthTools := make([]map[string]interface{}, 0, len(tools))
		for _, t := range tools {
			anthTools = append(anthTools, map[string]interface{}{
				"name":         t.Name,
				"description":  t.Description,
				"input_schema": t.Parameters,
			})
		}
		reqBody["tools"] = anthTools
	}

	rawReq, err := json.Marshal(reqBody)
	if err != nil {
		return StreamResult{}, err
	}

	endpoint := strings.TrimRight(cfg.BaseURL, "/")
	if !strings.HasSuffix(endpoint, "/messages") {
		endpoint += "/messages"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(rawReq))
	if err != nil {
		return StreamResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("anthropic-version", "2023-06-01")
	if cfg.APIKey != "" {
		req.Header.Set("x-api-key", cfg.APIKey)
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return StreamResult{}, fmt.Errorf("请求 Claude 接口失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		return StreamResult{}, fmt.Errorf("Claude 接口返回 HTTP %d: %s", resp.StatusCode, truncateError(string(body)))
	}

	var result StreamResult
	var contentBuf strings.Builder
	var thinkingBuf strings.Builder

	type tcAcc struct {
		id   string
		name string
		args strings.Builder
	}
	blocks := make(map[int]*tcAcc)
	blockIndices := make([]int, 0)

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		var evt struct {
			Type         string `json:"type"`
			Index        int    `json:"index"`
			ContentBlock *struct {
				Type string `json:"type"`
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"content_block"`
			Delta *struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				Thinking    string `json:"thinking"`
				PartialJSON string `json:"partial_json"`
			} `json:"delta"`
			Message *struct {
				Usage *struct {
					InputTokens  int `json:"input_tokens"`
					OutputTokens int `json:"output_tokens"`
				} `json:"usage"`
			} `json:"message"`
			Usage *struct {
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(payload), &evt); err != nil {
			continue
		}
		switch evt.Type {
		case "message_start":
			if evt.Message != nil && evt.Message.Usage != nil {
				result.Usage.PromptTokens = evt.Message.Usage.InputTokens
			}
		case "message_delta":
			if evt.Usage != nil {
				result.Usage.CompletionTokens = evt.Usage.OutputTokens
				result.Usage.TotalTokens = result.Usage.PromptTokens + result.Usage.CompletionTokens
			}
		case "content_block_start":
			if evt.ContentBlock != nil && evt.ContentBlock.Type == "tool_use" {
				blocks[evt.Index] = &tcAcc{id: evt.ContentBlock.ID, name: evt.ContentBlock.Name}
				blockIndices = append(blockIndices, evt.Index)
			}
		case "content_block_delta":
			if evt.Delta == nil {
				continue
			}
			switch evt.Delta.Type {
			case "text_delta":
				if evt.Delta.Text != "" {
					contentBuf.WriteString(evt.Delta.Text)
					if cb.OnText != nil {
						cb.OnText(evt.Delta.Text)
					}
				}
			case "thinking_delta":
				if evt.Delta.Thinking != "" {
					thinkingBuf.WriteString(evt.Delta.Thinking)
					if cb.OnThinking != nil {
						cb.OnThinking(evt.Delta.Thinking)
					}
				}
			case "input_json_delta":
				if acc, ok := blocks[evt.Index]; ok {
					acc.args.WriteString(evt.Delta.PartialJSON)
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return StreamResult{}, err
	}
	sort.Ints(blockIndices)
	for _, idx := range blockIndices {
		acc := blocks[idx]
		args := strings.TrimSpace(acc.args.String())
		if args == "" {
			args = "{}"
		}
		result.ToolCalls = append(result.ToolCalls, ToolCall{
			ID:        acc.id,
			Name:      acc.name,
			Arguments: args,
		})
	}
	result.Content = contentBuf.String()
	result.Thinking = thinkingBuf.String()
	return result, nil
}

func streamGemini(ctx context.Context, cfg ProviderConfig, messages []Message, tools []ToolDefinition, cb StreamCallbacks) (StreamResult, error) {
	var systemParts []map[string]interface{}
	contents := make([]map[string]interface{}, 0, len(messages))
	for _, m := range messages {
		if m.Role == "system" {
			systemParts = append(systemParts, map[string]interface{}{"text": m.Content})
			continue
		}
		if m.Role == "tool" {
			contents = append(contents, map[string]interface{}{
				"role": "user",
				"parts": []map[string]interface{}{
					{
						"functionResponse": map[string]interface{}{
							"name":     m.Name,
							"response": map[string]interface{}{"output": m.Content},
						},
					},
				},
			})
			continue
		}
		role := "user"
		if m.Role == "assistant" {
			role = "model"
		}
		parts := make([]map[string]interface{}, 0, len(m.ToolCalls)+1)
		if m.Content != "" {
			parts = append(parts, map[string]interface{}{"text": m.Content})
		}
		for _, tc := range m.ToolCalls {
			var argsObj interface{}
			if err := json.Unmarshal([]byte(tc.Arguments), &argsObj); err != nil || argsObj == nil {
				argsObj = map[string]interface{}{}
			}
			parts = append(parts, map[string]interface{}{
				"functionCall": map[string]interface{}{
					"name": tc.Name,
					"args": argsObj,
				},
			})
		}
		if len(parts) > 0 {
			contents = append(contents, map[string]interface{}{
				"role":  role,
				"parts": parts,
			})
		}
	}

	reqBody := map[string]interface{}{
		"contents": contents,
	}
	if len(systemParts) > 0 {
		reqBody["systemInstruction"] = map[string]interface{}{"parts": systemParts}
	}
	genCfg := map[string]interface{}{}
	if cfg.MaxTokens > 0 {
		genCfg["maxOutputTokens"] = cfg.MaxTokens
	}
	if cfg.Temperature >= 0 {
		genCfg["temperature"] = cfg.Temperature
	}
	if len(genCfg) > 0 {
		reqBody["generationConfig"] = genCfg
	}
	if len(tools) > 0 {
		decls := make([]map[string]interface{}, 0, len(tools))
		for _, t := range tools {
			decls = append(decls, map[string]interface{}{
				"name":        t.Name,
				"description": t.Description,
				"parameters":  t.Parameters,
			})
		}
		reqBody["tools"] = []map[string]interface{}{{"functionDeclarations": decls}}
	}

	rawReq, err := json.Marshal(reqBody)
	if err != nil {
		return StreamResult{}, err
	}

	base := strings.TrimRight(cfg.BaseURL, "/")
	if !strings.Contains(base, "/v1beta") {
		base += "/v1beta"
	}
	endpoint := fmt.Sprintf("%s/models/%s:streamGenerateContent?alt=sse", base, cfg.Model)
	if cfg.APIKey != "" {
		endpoint += "&key=" + cfg.APIKey
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(rawReq))
	if err != nil {
		return StreamResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := httpClient.Do(req)
	if err != nil {
		return StreamResult{}, fmt.Errorf("请求 Gemini 接口失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		return StreamResult{}, fmt.Errorf("Gemini 接口返回 HTTP %d: %s", resp.StatusCode, truncateError(string(body)))
	}

	var result StreamResult
	var contentBuf strings.Builder
	var thinkingBuf strings.Builder
	callIdx := 0

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		var chunk struct {
			Candidates []struct {
				Content struct {
					Parts []struct {
						Text         string `json:"text"`
						Thought      bool   `json:"thought"`
						FunctionCall *struct {
							Name string          `json:"name"`
							Args json.RawMessage `json:"args"`
						} `json:"functionCall"`
					} `json:"parts"`
				} `json:"content"`
			} `json:"candidates"`
			UsageMetadata *struct {
				PromptTokenCount     int `json:"promptTokenCount"`
				CandidatesTokenCount int `json:"candidatesTokenCount"`
				TotalTokenCount      int `json:"totalTokenCount"`
			} `json:"usageMetadata"`
		}
		if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
			continue
		}
		if chunk.UsageMetadata != nil {
			result.Usage = Usage{
				PromptTokens:     chunk.UsageMetadata.PromptTokenCount,
				CompletionTokens: chunk.UsageMetadata.CandidatesTokenCount,
				TotalTokens:      chunk.UsageMetadata.TotalTokenCount,
			}
		}
		if len(chunk.Candidates) == 0 {
			continue
		}
		for _, p := range chunk.Candidates[0].Content.Parts {
			if p.Text != "" {
				if p.Thought {
					thinkingBuf.WriteString(p.Text)
					if cb.OnThinking != nil {
						cb.OnThinking(p.Text)
					}
				} else {
					contentBuf.WriteString(p.Text)
					if cb.OnText != nil {
						cb.OnText(p.Text)
					}
				}
			}
			if p.FunctionCall != nil && p.FunctionCall.Name != "" {
				args := string(p.FunctionCall.Args)
				if strings.TrimSpace(args) == "" {
					args = "{}"
				}
				callIdx++
				result.ToolCalls = append(result.ToolCalls, ToolCall{
					ID:        fmt.Sprintf("gemini_call_%d", callIdx),
					Name:      p.FunctionCall.Name,
					Arguments: args,
				})
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return StreamResult{}, err
	}
	result.Content = contentBuf.String()
	result.Thinking = thinkingBuf.String()
	return result, nil
}

func truncateError(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 400 {
		return s[:400] + "..."
	}
	return s
}

var ErrNoProviderConfigured = errors.New("尚未配置 AI 模型供应商，请前往「设置 -> AI 助手」添加内网 vLLM 或其他模型配置")
