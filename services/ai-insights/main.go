package main

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
)

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "ai-insights"})
	})
	mux.HandleFunc("POST /v1/market/insights", func(w http.ResponseWriter, _ *http.Request) {
		// Never return a fabricated market answer. The real implementation must
		// build a verified portfolio/news/quotes context and call xAI Grok.
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": map[string]any{
				"code":      "GROK_NOT_CONFIGURED",
				"message":   "Grok analysis is not configured; no fabricated answer was generated.",
				"retryable": true,
			},
		})
	})
	port := os.Getenv("PORT")
	if port == "" {
		port = "8086"
	}
	logger.Info("ai-insights service started", "port", port)
	if err := http.ListenAndServe(":"+port, mux); err != nil {
		logger.Error("server stopped", "error", err)
	}
}
