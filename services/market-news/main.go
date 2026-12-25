package main

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
)

type NewsItem struct {
	ID     string `json:"id"`
	Tag    string `json:"tag"`
	Title  string `json:"title"`
	Source string `json:"source"`
	Impact string `json:"impact"`
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"status": "ok", "service": "market-news"})
	})
	mux.HandleFunc("GET /v1/news", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode([]NewsItem{
			{ID: "n_001", Tag: "РЫНОК", Title: "ЦБ сохранил ключевую ставку: что это значит для вкладов и облигаций", Source: "РБК", Impact: "positive_deposits"},
			{ID: "n_002", Tag: "АКЦИИ", Title: "Индекс Мосбиржи обновил максимум на фоне роста нефтяного сектора", Source: "Коммерсантъ", Impact: "moderate_growth"},
			{ID: "n_003", Tag: "МИР", Title: "ФРС США дала сигнал о возможном снижении ставки в следующем квартале", Source: "Bloomberg", Impact: "watch_currency"},
		})
	})
	port := os.Getenv("PORT")
	if port == "" {
		port = "8087"
	}
	logger.Info("market-news service started", "port", port)
	logger.Error("server stopped", "error", http.ListenAndServe(":"+port, mux))
}
