// ScriptEngine.ts
import { App, TFile, Notice } from 'obsidian';
import * as obsidian from 'obsidian';
import type ChemEditPlugin from './main';

export class ChemScriptEngine {
    plugin: ChemEditPlugin;

    constructor(plugin: ChemEditPlugin) {
        this.plugin = plugin;
    }

    async loadScripts() {
        if (!this.plugin.settings.enableScripting) return;

        const folderPath = this.plugin.settings.scriptsFolder || "ChemEdit/Scripts";
        const folder = this.plugin.app.vault.getAbstractFileByPath(folderPath);

        if (!folder) return;

        const files = this.plugin.app.vault.getFiles().filter(f => 
            f.path.startsWith(folderPath) && f.extension.toLowerCase() === 'js'
        );

        let loadedCount = 0;

        for (const file of files) {
            try {
                const code = await this.plugin.app.vault.read(file);
                
                // Provide a rich execution environment, injecting the Obsidian API natively
                const fn = new Function('app', 'plugin', 'obsidian', 'module', 'require', `
                    ${code}
                    return module.exports;
                `);
                
                const module = { exports: null };
                
                let executable;
                try {
                    // Try to compile/initialize the script
                    executable = fn(this.plugin.app, this.plugin, obsidian, module, require);
                } catch (execErr) {
                    console.error(`ChemEdit: Syntax/Init Error in script ${file.name}. (Check for top-level await or missing variables).`, execErr);
                    continue; // Skip this bad script and move to the next one
                }

                if (typeof executable === 'function') {
                    this.plugin.addCommand({
                        id: `run-script-${file.basename.toLowerCase().replace(/\s+/g, '-')}`,
                        name: `Run Script: ${file.basename}`,
                        callback: () => {
                            try {
                                executable(this.plugin.app, this.plugin, obsidian);
                            } catch (err: any) {
                                console.error(`ChemEdit Script Error (${file.name}):`, err);
                                new Notice(`Error in ${file.name}: ${err.message}`);
                            }
                        }
                    });
                    loadedCount++;
                } else {
                    console.warn(`ChemEdit: Script ${file.name} must export a function.`);
                }
            } catch (err: any) {
                console.error(`ChemEdit: Failed to load script ${file.name}`, err);
            }
        }
        
        if (loadedCount > 0) {
            console.debug(`ChemEdit: Successfully loaded ${loadedCount} user scripts.`);
        }
    }
}