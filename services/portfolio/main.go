package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	_ "modernc.org/sqlite"
)

type Server struct {
	db *sql.DB
}

type Position struct {
	ID            string  `json:"id"`
	InstrumentID  string  `json:"instrument_id"`
	Symbol        string  `json:"symbol"`
	Quantity      float64 `json:"quantity"`
	AverageCost   float64 `json:"average_cost"`
	CurrentPrice  float64 `json:"current_price"`
	CurrentValue  float64 `json:"current_value"`
	UnrealizedPnL float64 `json:"unrealized_pnl"`
	Currency      string  `json:"currency"`
	PriceStatus   string  `json:"price_status"`
	PriceAsOf     string  `json:"price_as_of,omitempty"`
}

type Transaction struct {
	ID            string  `json:"id"`
	ProfileID     string  `json:"profile_id"`
	InstrumentID  string  `json:"instrument_id"`
	OperationType string  `json:"operation_type"`
	ExecutedAt    string  `json:"executed_at"`
	Quantity      float64 `json:"quantity"`
	Price         float64 `json:"price"`
	Currency      string  `json:"currency"`
	SourceType    string  `json:"source_type"`
	ExternalID    string  `json:"external_id,omitempty"`
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func errorJSON(w http.ResponseWriter, status int, code, message string, retryable bool) {
	writeJSON(w, status, map[string]any{"error": map[string]any{
		"code": code, "message": message, "retryable": retryable,
	}})
}

func openDatabase(path string) (*sql.DB, error) {
	if path == "" {
		path = filepath.Join(os.TempDir(), "finova", "finova.sqlite")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	for _, pragma := range []string{
		"PRAGMA foreign_keys = ON",
		"PRAGMA journal_mode = WAL",
		"PRAGMA busy_timeout = 5000",
	} {
		if _, err := db.Exec(pragma); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	return db, nil
}

func migrate(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  instrument_id TEXT NOT NULL,
  operation_type TEXT NOT NULL,
  executed_at TEXT NOT NULL,
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  currency TEXT NOT NULL,
  source_type TEXT NOT NULL,
  external_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transactions_profile_time
  ON transactions(profile_id, executed_at);
`)
	return err
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	if err := s.db.PingContext(r.Context()); err != nil {
		errorJSON(w, http.StatusServiceUnavailable, "DATABASE_UNAVAILABLE", err.Error(), true)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "service": "portfolio"})
}

func (s *Server) transactions(w http.ResponseWriter, r *http.Request) {
	profileID := r.URL.Query().Get("profile_id")
	if profileID == "" {
		profileID = "local"
	}
	rows, err := s.db.QueryContext(r.Context(), `
SELECT id, profile_id, instrument_id, operation_type, executed_at,
       quantity, price, currency, source_type, COALESCE(external_id, '')
FROM transactions WHERE profile_id = ? ORDER BY executed_at DESC`, profileID)
	if err != nil {
		errorJSON(w, http.StatusInternalServerError, "TRANSACTION_QUERY_FAILED", err.Error(), true)
		return
	}
	defer rows.Close()
	result := make([]Transaction, 0)
	for rows.Next() {
		var item Transaction
		if err := rows.Scan(&item.ID, &item.ProfileID, &item.InstrumentID, &item.OperationType,
			&item.ExecutedAt, &item.Quantity, &item.Price, &item.Currency, &item.SourceType, &item.ExternalID); err != nil {
			errorJSON(w, http.StatusInternalServerError, "TRANSACTION_SCAN_FAILED", err.Error(), true)
			return
		}
		result = append(result, item)
	}
	if err := rows.Err(); err != nil {
		errorJSON(w, http.StatusInternalServerError, "TRANSACTION_READ_FAILED", err.Error(), true)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"profile_id": profileID, "transactions": result})
}

func (s *Server) summary(w http.ResponseWriter, r *http.Request) {
	profileID := r.URL.Query().Get("profile_id")
	if profileID == "" {
		profileID = "local"
	}
	var count int
	if err := s.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM transactions WHERE profile_id = ?`, profileID).Scan(&count); err != nil {
		errorJSON(w, http.StatusInternalServerError, "PORTFOLIO_SUMMARY_FAILED", err.Error(), true)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"profile_id":        profileID,
		"transaction_count": count,
		"data_status":       "stored_transactions_only",
		"data_as_of":        time.Now().UTC().Format(time.RFC3339),
		"positions":         []any{},
		"message":           "No positions are invented. Import verified transactions and real quotes to calculate the portfolio.",
	})
}

func (s *Server) addTransaction(w http.ResponseWriter, r *http.Request) {
	var item Transaction
	if err := json.NewDecoder(r.Body).Decode(&item); err != nil {
		errorJSON(w, http.StatusBadRequest, "INVALID_JSON", "Request body must be valid JSON", false)
		return
	}
	if item.ID == "" || item.InstrumentID == "" || item.OperationType == "" || item.Quantity <= 0 || item.Price < 0 || item.Currency == "" || item.SourceType == "" {
		errorJSON(w, http.StatusUnprocessableEntity, "INVALID_TRANSACTION", "id, instrument_id, operation_type, positive quantity, currency and source_type are required", false)
		return
	}
	if item.ProfileID == "" {
		item.ProfileID = "local"
	}
	idempotency := r.Header.Get("Idempotency-Key")
	if idempotency == "" {
		errorJSON(w, http.StatusBadRequest, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required", false)
		return
	}
	if item.ExecutedAt == "" {
		item.ExecutedAt = time.Now().UTC().Format(time.RFC3339)
	}
	_, err := s.db.ExecContext(r.Context(), `
INSERT INTO transactions (id, profile_id, instrument_id, operation_type, executed_at,
  quantity, price, currency, source_type, external_id, idempotency_key, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		item.ID, item.ProfileID, item.InstrumentID, item.OperationType, item.ExecutedAt,
		item.Quantity, item.Price, item.Currency, item.SourceType, item.ExternalID,
		idempotency, time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		if errors.Is(err, context.Canceled) {
			errorJSON(w, http.StatusRequestTimeout, "REQUEST_CANCELED", err.Error(), true)
			return
		}
		errorJSON(w, http.StatusConflict, "TRANSACTION_NOT_CREATED", err.Error(), false)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"transaction": item, "stored": true})
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	db, err := openDatabase(os.Getenv("FINOVA_DATA_DB"))
	if err != nil {
		logger.Error("database open failed", "error", err)
		os.Exit(1)
	}
	defer db.Close()
	if err := migrate(context.Background(), db); err != nil {
		logger.Error("database migration failed", "error", err)
		os.Exit(1)
	}

	server := &Server{db: db}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", server.health)
	mux.HandleFunc("GET /v1/portfolio/summary", server.summary)
	mux.HandleFunc("GET /v1/transactions", server.transactions)
	mux.HandleFunc("POST /v1/transactions", server.addTransaction)

	port := os.Getenv("PORT")
	if port == "" {
		port = "8090"
	}
	logger.Info("portfolio service started", "port", port)
	if err := http.ListenAndServe(":"+port, mux); err != nil {
		logger.Error("server stopped", "error", err)
	}
	_ = strconv.IntSize
}
