import { useCallback, useEffect, useState } from "react";
import { listMeetingTypes, type CatalogResult } from "./api";

export function useMeetingTypes() {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<CatalogResult>();
  useEffect(() => {
    const controller = new AbortController();
    listMeetingTypes(controller.signal).then((response) => {
      if (!controller.signal.aborted) setResult(response);
    });
    return () => controller.abort();
  }, [attempt]);
  const reload = useCallback(() => {
    setResult(undefined);
    setAttempt((current) => current + 1);
  }, []);
  return { result, setResult, reload };
}
