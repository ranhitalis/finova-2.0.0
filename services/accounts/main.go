package main

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
)

type Account struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Balance  int64  `json:"balance"`
	Currency string `json:"currency"`
	Status   string `json:"status"`
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"status": "ok", "service": "accounts"})
	})
	mux.HandleFunc("GET /v1/accounts", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode([]Account{
			{ID: "acc_main", Name: "Основной счёт", Balance: 38439000, Currency: "RUB", Status: "active"},
			{ID: "acc_savings", Name: "Накопительный счёт", Balance: 21000000, Currency: "RUB", Status: "active"},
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
