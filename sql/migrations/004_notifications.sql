CREATE TABLE notifications (
    event_id text PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel text NOT NULL DEFAULT 'email',
    status text NOT NULL DEFAULT 'sent',
    sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX notifications_order_id_idx ON notifications (order_id);
