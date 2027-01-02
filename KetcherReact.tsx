import React, { useMemo } from "react";
import { Editor } from "ketcher-react";
import { StandaloneStructServiceProvider } from "ketcher-standalone";
import { Ketcher } from "ketcher-core";
import "ketcher-react/dist/index.css";
import { setKetcherLanguage } from "./ketcher-lang";
import { currentLanguage } from "./universal/i18n/i18n";

type Props = {
	data: string;
	onInit: (ketcher: Ketcher, subscriber: unknown) => void;
	onChange: () => void;
};

const KetcherReact = ({ data, onInit, onChange }: Props) => {
    // Generate a unique provider for this specific instance so the background 
    // renderer and popup editor don't fight over the same engine.
    const structServiceProvider = useMemo(() => new StandaloneStructServiceProvider(), []);
    useMemo(() => setKetcherLanguage(currentLanguage()), []);

	return (
		<div style={{ width: '100%', height: '100%' }}>
			<Editor
				errorHandler={(_message: string) => { }}
				staticResourcesUrl={""}
				// Image-to-structure needs Ketcher's remote Imago service, which the offline
				// standalone build does not include, so the button would do nothing.
				buttons={{ recognize: { hidden: true } }}
				structServiceProvider={structServiceProvider}
				onInit={(ketcher: Ketcher) => {
                    // Try/Catch prevents malformed data from breaking the editor
                    try { void ketcher.setMolecule(data); } catch { /* not needed here */ }
					const subscriber: unknown = ketcher.editor.subscribe("change", operations => { onChange() })
					onInit(ketcher, subscriber);
				}}
			/>
		</div>
	);
};

export default KetcherReact;