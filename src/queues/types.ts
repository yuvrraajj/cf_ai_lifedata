export interface IngestMessage {
  userId: string;
  source: "apple_health";
  batchId: string;
  r2Key: string;
}
