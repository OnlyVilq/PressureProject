CREATE TABLE IF NOT EXISTS measurements (
    id SERIAL PRIMARY KEY,
    systolic SMALLINT NOT NULL CHECK (systolic BETWEEN 40 AND 300),
    diastolic SMALLINT NOT NULL CHECK (diastolic BETWEEN 30 AND 200),
    pulse SMALLINT NOT NULL CHECK (pulse BETWEEN 25 AND 250),
    measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_measurements_measured_at
    ON measurements (measured_at DESC);
