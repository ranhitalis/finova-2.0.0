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
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "accounts"})
	})
	mux.HandleFunc("GET /v1/accounts", func(w http.ResponseWriter, _ *http.Request) {
		// No demo accounts are seeded. The production implementation must read
		// accounts from the configured repository or return an empty collection.
		writeJSON(w, http.StatusOK, []any{})
	})
	mux.HandleFunc("POST /v1/accounts", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusNotImplemented, map[string]any{
			"error": map[string]any{
				"code":      "ACCOUNT_REPOSITORY_NOT_CONFIGURED",
				"message":   "Account persistence is not configured yet; no fake account was created.",
				"retryable": false,
			},
		})
	})

	port := os.Getenv("PORT")
	if port == "" {
		port = "8081"
	}
	logger.Info("accounts service started", "port", port)
	if err := http.ListenAndServe(":"+port, mux); err != nil {
		logger.Error("server stopped", "error", err)
	}
}
