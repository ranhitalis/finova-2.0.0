package main

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
)

type Insight struct {
	Sentiment       string `json:"sentiment"`
	Summary         string `json:"summary"`
	Risk            string `json:"risk"`
	SuggestedAction string `json:"suggested_action"`
	Disclaimer      string `json:"disclaimer"`
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"status": "ok", "service": "ai-insights"})
	})
	mux.HandleFunc("POST /v1/market/insights", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(Insight{
			Sentiment:       "moderately_positive",
			Summary:         "Сохранение ключевой ставки поддерживает вклады и короткие облигации, а акции нефтяного сектора растут.",
			Risk:            "moderate",
			SuggestedAction: "observe",
			Disclaimer:      "Не является инвестиционной рекомендацией.",
		})
	})
	port := os.Getenv("PORT")
	if port == "" {
		port = "8086"
	}
	logger.Info("ai-insights service started", "port", port)
	logger.Error("server stopped", "error", http.ListenAndServe(":"+port, mux))
}
