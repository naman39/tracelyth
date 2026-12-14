ALTER TABLE "incident_analyses" ADD COLUMN "input_tokens" integer;--> statement-breakpoint
ALTER TABLE "incident_analyses" ADD COLUMN "output_tokens" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "incident_analyses_one_pending_uq" ON "incident_analyses" USING btree ("incident_id") WHERE "incident_analyses"."status" = 'pending';