// Plain JS is copied by __build__.py; share the original comparer widget/layout.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { RgthreeImageComparer } from "./image_comparer.js";
import { RgthreeBaseServerNode } from "./base_node.js";
import { addConnectionLayoutSupport } from "./utils.js";

export class RgthreeImageComparerEncrypt extends RgthreeImageComparer {
    static title = "Image Comparer Encrypt (rgthree)";
    static type = "Image Comparer Encrypt (rgthree)";
    static comfyClass = "Image Comparer Encrypt (rgthree)";
    // Must be own properties: the original comparer may already be registered.
    static __registeredForOverride__ = false;
    static nodeDef = null;

    constructor(title = RgthreeImageComparerEncrypt.title) {
        super(title);
        this.encryptedUrls = [];
        this.encryptedGeneration = 0;
    }

    onNodeCreated() {
        super.onNodeCreated();
        // Never store image bytes or temporary Blob URLs in workflow JSON.
        this.canvasWidget.serializeValue = () => ({ images: [] });
    }

    clearEncryptedImages() {
        this.encryptedGeneration = (this.encryptedGeneration || 0) + 1;
        if (this.canvasWidget) this.canvasWidget.value = { images: [] };
        this.imgs = [];
        for (const url of this.encryptedUrls || []) URL.revokeObjectURL(url);
        this.encryptedUrls = [];
    }

    async onExecuted(output) {
        // Do not call the ordinary comparer: it constructs plaintext /view URLs.
        this.clearEncryptedImages();
        const generation = this.encryptedGeneration;
        const urls = [], images = [], entries = [];
        const a = output.a_images || [], b = output.b_images || [];
        const multiple = a.length + b.length > 2;
        try {
            for (const [prefix, group] of [["A", a], ["B", b]]) {
                for (const [index, entry] of group.entries()) {
                    if (!entry.encrypted_file) throw new Error("Expected encrypted comparison image; rerun the node");
                    const query = new URLSearchParams({ file: entry.encrypted_file });
                    const response = await api.fetchApi(`/rgthree/encrypted_comparer/view?${query}`, { cache: "no-store" });
                    if (!response.ok) throw new Error(await response.text());
                    const blob = await response.blob();
                    if (generation !== this.encryptedGeneration) return;
                    const url = URL.createObjectURL(blob);
                    urls.push(url);
                    // Decode before ACK: failed transfers/decodes leave a retryable server copy.
                    const image = new Image(); image.src = url;
                    await image.decode();
                    if (generation !== this.encryptedGeneration) return;
                    images.push({ name: group.length > 1 || multiple ? `${prefix}${index + 1}` : prefix,
                                  selected: index === 0, url });
                    entries.push(entry);
                }
            }
            if (generation !== this.encryptedGeneration) return;
            this.encryptedUrls = urls.splice(0);
            this.canvasWidget.value = { images };
            this.setDirtyCanvas(true, true);
            for (const entry of entries) {
                try {
                    const query = new URLSearchParams({ file: entry.encrypted_file });
                    const response = await api.fetchApi(`/rgthree/encrypted_comparer/ack?${query}`, { method: "POST" });
                    if (!response.ok) console.warn("Encrypted comparer cleanup deferred until expiry");
                } catch (error) { console.warn("Encrypted comparer cleanup deferred", error); }
            }
        } catch (error) {
            console.error("Encrypted comparer: rerun the node to retry", error);
            if (generation === this.encryptedGeneration) {
                app.ui?.dialog?.show(`Encrypted comparer: ${error.message}. Run the node again to retry.`);
            }
        } finally {
            for (const url of urls) URL.revokeObjectURL(url);
        }
    }

    onSerialize(serialised) {
        super.onSerialize(serialised);
        for (const [index, widget] of this.widgets.entries()) {
            if (widget.name === "rgthree_comparer" && serialised.widgets_values) {
                serialised.widgets_values[index] = { images: [] };
            }
        }
    }

    onRemoved() {
        this.clearEncryptedImages();
        super.onRemoved?.();
    }

    static setUp(comfyClass, nodeData) {
        RgthreeBaseServerNode.registerForOverride(comfyClass, nodeData, RgthreeImageComparerEncrypt);
    }

    static onRegisteredForOverride(comfyClass) {
        addConnectionLayoutSupport(this, app, [["Left", "Right"], ["Right", "Left"]]);
        this.category = comfyClass.category;
    }
}

app.registerExtension({
    name: "rgthree.ImageComparerEncrypt",
    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === RgthreeImageComparerEncrypt.type) {
            RgthreeImageComparerEncrypt.setUp(nodeType, nodeData);
        }
    },
});
