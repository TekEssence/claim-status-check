import type { FormEvent } from "react";
import { FileSpreadsheet, KeyRound, LoaderCircle, Play, Square } from "lucide-react";
import { PortalUploadCard } from "../../../../components/portal-workflow/PortalUploadCard";

type Props = {
  inputFile: File | null;
  credentialFile: File | null;
  isRunning: boolean;
  canStart: boolean;
  onInputFileChange: (file: File | null) => void;
  onCredentialFileChange: (file: File | null) => void;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
};

export function ApexNoridianInputForm(props: Props) {
  return (
    <form onSubmit={props.onSubmit} className="space-y-5">
      <div className="rounded-xl border border-blue-100 bg-blue-50/70 p-4 text-sm text-blue-900">
        Enter Patient Name as FIRST NAME, LAST NAME, with an optional trailing initial. The lookup skips the initial and retries with the names swapped if the first lookup fails.
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <PortalUploadCard mode="file" accept=".xlsx" acceptedFormats=".xlsx" description="Upload the Noridian login workbook with Username and Password for the selected project. Enter the emailed verification code when prompted." fileName={props.credentialFile?.name} icon={KeyRound} inputId="noridianEligibilityCredentials" onFileSelect={props.onCredentialFileChange} sizeHint="25 MB" title="Upload Noridian Login File" />
        <PortalUploadCard mode="file" accept=".xlsx" acceptedFormats=".xlsx" description="Upload the eligibility workbook with Patient Name and a Medicare number column such as Subscriber No or Member ID. Include Patient DOB to enter the date of birth in Noridian." fileName={props.inputFile?.name} icon={FileSpreadsheet} inputId="noridianEligibilityInput" onFileSelect={props.onInputFileChange} sizeHint="25 MB" title="Upload Eligibility File" />
      </div>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={!props.canStart} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50">
          {props.isRunning ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Start Noridian verification
        </button>
        {props.isRunning && <button type="button" onClick={props.onCancel} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700"><Square className="h-4 w-4" />Cancel</button>}
      </div>
    </form>
  );
}
