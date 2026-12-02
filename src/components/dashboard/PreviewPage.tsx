'use client';
import { useEffect, useState } from 'react';

// In-progress view, visible only to users on PREVIEW_VIEW_USER_IDS
// (see src/lib/previewAccess.ts). Build the new view here.
export default function PreviewPage() {
  const [data, setData] = useState<{ generatedAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/preview')
      .then((res) => {
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        return res.json();
      })
      .then(setData)
      .catch((err) => setError(err.message));
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-semibold text-slate-800">Preview</h2>
        <span className="text-xs bg-amber-50 text-amber-700 px-2 py-0.5 rounded-full border border-amber-200">
          Only visible to you
        </span>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600">
        {error && <p className="text-red-600">{error}</p>}
        {!error && !data && <p>Loading…</p>}
        {data && <p>Placeholder view. API reachable as of {new Date(data.generatedAt).toLocaleString()}.</p>}
      </div>
    </div>
  );
}
