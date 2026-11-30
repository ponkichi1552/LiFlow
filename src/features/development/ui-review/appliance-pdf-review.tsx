import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { NavigationHeader } from '@/components/planner-ui';
import { SettingsHeader } from '@/components/settings-header';
import { ApplianceManualAction } from '@/features/appliance-care/appliance-manual-action';
import { encodeManualBytes } from '@/features/appliance-care/manual-document';
import { storeApplianceManualInside } from '@/platform/storage/appliance-manual-storage';

function sampleManual() {
  const page = (content: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 420] /Resources << /Font << /F1 5 0 R >> >> /Contents ${content} 0 R >>`;
  const stream = (content: string) => `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    page(6), page(7), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 16 Tf 24 380 Td (Sample manual - Page 1) Tj ET\n'),
    stream('BT /F1 16 Tf 24 380 Td (Filter cleaning - Page 2) Tj ET\n0.1 0.5 0.7 RG 3 w 72 145 156 190 re S\n'),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeManualBytes(Uint8Array.from(pdf, character => character.charCodeAt(0)));
}

export function AppliancePdfReview({ onBack }: { onBack(): void }) {
  const [manual, setManual] = useState<{ database: SQLiteDatabase; digest: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let database: SQLiteDatabase | undefined;
    const prepare = async () => {
      const sample = await openDatabaseAsync(':memory:', { useNewConnection: true });
      try {
        await sample.execAsync('CREATE TABLE appliance_manual_documents (sha256 TEXT PRIMARY KEY, byte_length INTEGER NOT NULL, content_base64 TEXT NOT NULL)');
        const digest = await storeApplianceManualInside(sample, sampleManual());
        await sample.execAsync(`CREATE TABLE appliances (id TEXT PRIMARY KEY, household_id TEXT NOT NULL, local_owner_uid TEXT, analysis_json TEXT)`);
        await sample.runAsync(`INSERT INTO appliances (id,household_id,analysis_json) VALUES ('sample','local-household',?)`,
          JSON.stringify({ manualSource: { sha256: digest } }));
        if (active) { database = sample; setManual({ database, digest }); }
      } finally {
        if (!database) await sample.closeAsync();
      }
    };
    void prepare().catch(() => { if (active) setFailed(true); });
    return () => { active = false; void database?.closeAsync().catch(() => {}); };
  }, []);

  const readScope = { kind: 'appliance' as const, id: 'sample', owner: null };
  return <View style={{ flex: 1 }}>
    <NavigationHeader><SettingsHeader title="取扱説明書" onBack={onBack} backAccessibilityLabel="UI確認用データ一覧へ戻る" /></NavigationHeader>
    <View style={{ padding: 16, gap: 12 }}>
      {manual ? <>
        <ApplianceManualAction {...manual} readScope={readScope} accessKey="sample-manual" label="確認用フィルター" />
        <ApplianceManualAction {...manual} readScope={readScope} accessKey="sample-manual-page" label="確認用フィルター" page={2} />
      </> : failed ? <Text accessibilityRole="alert">確認用の説明書を準備できませんでした。</Text> : null}
    </View>
  </View>;
}
