import * as THREE from 'three';

/**
 * Exact leaf-bone tail directions in glTF Y-up space, measured from the
 * inspected Tripo FBX armature in Blender (converted via (x, y, z)_B -> (x, z, -y)_glTF).
 */
const LEAF_REST_WORLD_DIRS = {
  Thumb_Tip: new THREE.Vector3(0.03296, 0.06181, 0.01236).normalize(),
  Index_DIP: new THREE.Vector3(0.02885, 0.08654, 0.00412).normalize(),
  Middle_DIP: new THREE.Vector3(0.01236, 0.09890, 0.01236).normalize(),
  Ring_DIP: new THREE.Vector3(0.00824, 0.09066, 0.02885).normalize(),
  Pinky_PIP: new THREE.Vector3(-0.03709, 0.10714, 0.04121).normalize(),
};

/**
 * Hierarchical finger chains mapping our 21-bone Mystical Hand rig
 * to MediaPipe 21-landmark segments [startLm, endLm].
 *
 * Metacarpal bones (Index_Meta, Middle_Meta, Ring_Meta, Pinky_Meta) are kept
 * anchored to preserve palm mesh integrity; phalanges + thumb CMC/MCP/IP/Tip
 * are driven directly from 3D landmark vectors.
 */
const FINGER_CHAINS = [
  {
    name: 'thumb',
    bones: [
      { bone: 'Thumb_CMC', lmA: 1, lmB: 2, weight: 0.65, maxAngle: 1.1 },
      { bone: 'Thumb_MCP', lmA: 2, lmB: 3, weight: 0.95, maxAngle: 1.25 },
      { bone: 'Thumb_IP', lmA: 3, lmB: 4, weight: 0.95, maxAngle: 1.45 },
      { bone: 'Thumb_Tip', lmA: 3, lmB: 4, weight: 0.45, maxAngle: 1.1 },
    ],
  },
  {
    name: 'index',
    bones: [
      { bone: 'Index_MCP', lmA: 5, lmB: 6, weight: 1.0, maxAngle: 1.7 },
      { bone: 'Index_PIP', lmA: 6, lmB: 7, weight: 1.0, maxAngle: 1.9 },
      { bone: 'Index_DIP', lmA: 7, lmB: 8, weight: 1.0, maxAngle: 1.6 },
    ],
  },
  {
    name: 'middle',
    bones: [
      { bone: 'Middle_MCP', lmA: 9, lmB: 10, weight: 1.0, maxAngle: 1.7 },
      { bone: 'Middle_PIP', lmA: 10, lmB: 11, weight: 1.0, maxAngle: 1.9 },
      { bone: 'Middle_DIP', lmA: 11, lmB: 12, weight: 1.0, maxAngle: 1.6 },
    ],
  },
  {
    name: 'ring',
    bones: [
      { bone: 'Ring_MCP', lmA: 13, lmB: 14, weight: 1.0, maxAngle: 1.7 },
      { bone: 'Ring_PIP', lmA: 14, lmB: 15, weight: 1.0, maxAngle: 1.9 },
      { bone: 'Ring_DIP', lmA: 15, lmB: 16, weight: 1.0, maxAngle: 1.6 },
    ],
  },
  {
    name: 'pinky',
    // Tripo rig has 2 phalanx bones on pinky (Pinky_MCP -> Pinky_PIP)
    bones: [
      { bone: 'Pinky_MCP', lmA: 17, lmB: 18, weight: 1.0, maxAngle: 1.7 },
      { bone: 'Pinky_PIP', lmA: 18, lmB: 20, weight: 1.0, maxAngle: 1.95 },
    ],
  },
];

// MediaPipe hand skeleton connections for 3D landmark debug visualization
export const MP_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

// Reusable math scratch objects (avoid GC allocations per frame)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vTarget = new THREE.Vector3();
const _vCurr = new THREE.Vector3();
const _qParentWorld = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _qRestIfUnrotated = new THREE.Quaternion();
const _qDeltaWorld = new THREE.Quaternion();
const _qTargetWorld = new THREE.Quaternion();
const _qLocalTarget = new THREE.Quaternion();
const _qIdentity = new THREE.Quaternion();
const _mObs = new THREE.Matrix4();
const _mDelta = new THREE.Matrix4();
const _qPalmDelta = new THREE.Quaternion();
const _axis = new THREE.Vector3();

export class HandRetargeter {
  constructor(modelRoot, skeleton) {
    this.modelRoot = modelRoot;
    this.skeleton = skeleton;
    this.bones = new Map();
    this.restData = new Map();

    // Options tunable from UI
    this.smoothing = 0.45; // 0 = no smoothing, 0.9 = heavy smoothing
    this.curlGain = 1.05;
    this.mirrorMode = 'auto'; // 'auto' | 'none' | 'force'
    this.trackPosition = true;
    this.trackRotation = true;

    this.baseRootPosition = modelRoot.position.clone();
    this.baseRootQuaternion = modelRoot.quaternion.clone();
    this.targetRootPos = this.baseRootPosition.clone();
    this.targetRootQuat = this.baseRootQuaternion.clone();

    // Index bones
    for (const bone of skeleton.bones) {
      this.bones.set(bone.name, bone);
    }

    this._captureRestPose();
    this._createLandmarkDebugGroup();
  }

  _captureRestPose() {
    this.modelRoot.updateMatrixWorld(true);

    const worldPos = (name) => {
      const b = this.bones.get(name);
      if (!b) return new THREE.Vector3();
      return new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
    };

    // Capture each bone's rest local quaternion, rest world quaternion, and local bone axis
    for (const [name, bone] of this.bones) {
      const restLocalQuat = bone.quaternion.clone();
      const restWorldQuat = new THREE.Quaternion();
      bone.getWorldQuaternion(restWorldQuat);

      // Compute rest world direction from bone head -> primary child head (or known leaf dir)
      let restWorldDir;
      const boneChild = bone.children.find((c) => c.isBone);
      if (boneChild) {
        const head = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld);
        const tail = new THREE.Vector3().setFromMatrixPosition(boneChild.matrixWorld);
        restWorldDir = tail.sub(head);
        if (restWorldDir.lengthSq() < 1e-8) {
          restWorldDir.set(0, 1, 0);
        } else {
          restWorldDir.normalize();
        }
      } else if (LEAF_REST_WORLD_DIRS[name]) {
        restWorldDir = LEAF_REST_WORLD_DIRS[name].clone();
      } else {
        restWorldDir = new THREE.Vector3(0, 1, 0);
      }

      // Express rest bone direction in the bone's own local space
      const restLocalAxis = restWorldDir.clone().applyQuaternion(restWorldQuat.clone().invert()).normalize();

      this.restData.set(name, {
        restLocalQuat,
        restWorldQuat,
        restWorldDir,
        restLocalAxis,
      });
    }

    // Build orthonormal Rest Palm Basis from model's actual knuckles & palm root
    // Right hand in glTF Y-up: fingers +Y, thumb +X, palm facing +Z
    const pPalm = worldPos('Palm');
    const pIndex = worldPos('Index_MCP');
    const pMiddle = worldPos('Middle_MCP');
    const pPinky = worldPos('Pinky_MCP');

    const rUp = pMiddle.clone().sub(pPalm).normalize();
    const rAcross = pIndex.clone().sub(pPinky).normalize(); // points toward thumb (+X)
    const rNormal = new THREE.Vector3().crossVectors(rAcross, rUp).normalize(); // points out of palm (+Z)
    const rSide = new THREE.Vector3().crossVectors(rUp, rNormal).normalize(); // exact orthonormal +X

    this.restPalmBasis = new THREE.Matrix4().makeBasis(rSide, rUp, rNormal);
    this.restPalmBasisInv = this.restPalmBasis.clone().transpose();

    // Store world rest palm center for offsetting 3D debug landmarks
    this.restPalmCenter = pMiddle.clone().lerp(pPalm, 0.5);
  }

  _createLandmarkDebugGroup() {
    this.landmarkGroup = new THREE.Group();
    this.landmarkGroup.name = 'MediaPipe3DLandmarks';
    this.landmarkGroup.visible = false;

    const sphereGeo = new THREE.SphereGeometry(0.014, 12, 12);
    const tipMat = new THREE.MeshStandardMaterial({ color: 0xff8c42, emissive: 0xff5a14, emissiveIntensity: 0.7 });
    const jointMat = new THREE.MeshStandardMaterial({ color: 0x4ad9e8, emissive: 0x197a8f, emissiveIntensity: 0.6 });
    const tipIndices = new Set([4, 8, 12, 16, 20]);

    this.lmSpheres = [];
    for (let i = 0; i < 21; i++) {
      const m = new THREE.Mesh(sphereGeo, tipIndices.has(i) ? tipMat : jointMat);
      this.landmarkGroup.add(m);
      this.lmSpheres.push(m);
    }

    const linePositions = new Float32Array(MP_CONNECTIONS.length * 2 * 3);
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
    const lineMat = new THREE.LineBasicMaterial({ color: 0x62e5f5, transparent: true, opacity: 0.85 });
    this.lmLines = new THREE.LineSegments(lineGeo, lineMat);
    this.landmarkGroup.add(this.lmLines);
  }

  getLandmarkDebugGroup() {
    return this.landmarkGroup;
  }

  setShowLandmarks3D(visible) {
    this.landmarkGroup.visible = visible;
  }

  resetRestPose() {
    this.modelRoot.position.copy(this.baseRootPosition);
    this.modelRoot.quaternion.copy(this.baseRootQuaternion);
    this.targetRootPos.copy(this.baseRootPosition);
    this.targetRootQuat.copy(this.baseRootQuaternion);
    for (const [name, bone] of this.bones) {
      const rest = this.restData.get(name);
      if (rest) bone.quaternion.copy(rest.restLocalQuat);
    }
    this.modelRoot.updateMatrixWorld(true);
  }

  /**
   * Apply a MediaPipe HandLandmarker result for one hand to the 3D rigged hand.
   * @param {Array<{x,y,z}>} worldLandmarks - 21 metric 3D landmarks
   * @param {Array<{x,y,z}>} normLandmarks  - 21 normalized image-space landmarks
   * @param {string} handedness             - 'Left' or 'Right' from MediaPipe
   */
  applyMediaPipe(worldLandmarks, normLandmarks, handedness = 'Right') {
    if (!worldLandmarks || worldLandmarks.length < 21) return;

    // Decide whether to mirror X so a left hand video cleanly drives this right-hand model
    let mirrorX = false;
    if (this.mirrorMode === 'force') {
      mirrorX = true;
    } else if (this.mirrorMode === 'auto') {
      // MediaPipe reports anatomical handedness assuming a mirrored selfie camera,
      // OR in raw non-mirrored video a right hand facing camera often reads as "Left".
      // Let's check actual thumb-to-pinky geometric handedness in 3D space!
      // For our Right Hand model: when palm faces +Z and fingers point +Y, thumb (1) is +X relative to pinky (17).
      // Actually, mirror strictly on explicit 'Left' when mirrorMode === 'auto' ONLY if geometry indicates opposite chirality!
      mirrorX = this._isLeftHandGeometry(worldLandmarks);
    }

    const xSign = mirrorX ? -1 : 1;

    // Convert MediaPipe worldLandmarks (X right, Y down, Z away) -> Three.js (X right, Y up, Z toward viewer)
    const pts = worldLandmarks.map(
      (lm) => new THREE.Vector3(lm.x * xSign, -lm.y, -lm.z)
    );

    // Update 3D landmark debug helper (scaled & offset beside/over the hand)
    if (this.landmarkGroup.visible) {
      const scale = 4.2;
      const offset = new THREE.Vector3(0.62, 0.55, 0);
      for (let i = 0; i < 21; i++) {
        this.lmSpheres[i].position.copy(pts[i]).multiplyScalar(scale).add(offset);
      }
      const attr = this.lmLines.geometry.attributes.position;
      let idx = 0;
      for (const [a, b] of MP_CONNECTIONS) {
        const pa = this.lmSpheres[a].position;
        const pb = this.lmSpheres[b].position;
        attr.setXYZ(idx++, pa.x, pa.y, pa.z);
        attr.setXYZ(idx++, pb.x, pb.y, pb.z);
      }
      attr.needsUpdate = true;
    }

    const alpha = 1.0 - THREE.MathUtils.clamp(this.smoothing, 0.02, 0.94);

    // 1) Compute Observed Palm Orthonormal Basis from Wrist (0), Index MCP (5), Middle MCP (9), Pinky MCP (17)
    const oUp = _vA.copy(pts[9]).sub(pts[0]).normalize();
    const oAcross = _vB.copy(pts[5]).sub(pts[17]).normalize(); // pinky -> index (+X for right hand)
    const oNormal = _vC.crossVectors(oAcross, oUp).normalize(); // palm normal (+Z when facing viewer)
    const oSide = new THREE.Vector3().crossVectors(oUp, oNormal).normalize();

    if (oUp.lengthSq() > 0.5 && oNormal.lengthSq() > 0.5 && oSide.lengthSq() > 0.5) {
      _mObs.makeBasis(oSide, oUp, oNormal);
      // Q_palmDelta maps restPalmBasis -> obsPalmBasis
      _mDelta.multiplyMatrices(_mObs, this.restPalmBasisInv);
      _qPalmDelta.setFromRotationMatrix(_mDelta);

      if (this.trackRotation) {
        this.targetRootQuat.copy(_qPalmDelta).multiply(this.baseRootQuaternion);
      } else {
        this.targetRootQuat.copy(this.baseRootQuaternion);
      }
      this.modelRoot.quaternion.slerp(this.targetRootQuat, alpha);
    }

    // 2) Optional smooth wrist translation from normalized image position + hand apparent size
    if (this.trackPosition && normLandmarks && normLandmarks.length >= 10) {
      const wrist2d = normLandmarks[0];
      const mid2d = normLandmarks[9];
      const apparentSize = Math.hypot(mid2d.x - wrist2d.x, mid2d.y - wrist2d.y);
      const tx = (wrist2d.x - 0.5) * (mirrorX ? -1.4 : 1.4);
      const ty = (0.65 - wrist2d.y) * 1.25;
      const tz = THREE.MathUtils.clamp((apparentSize - 0.26) * 2.2, -0.55, 0.55);
      this.targetRootPos.set(
        this.baseRootPosition.x + tx,
        this.baseRootPosition.y + ty,
        this.baseRootPosition.z + tz
      );
    } else {
      this.targetRootPos.copy(this.baseRootPosition);
    }
    this.modelRoot.position.lerp(this.targetRootPos, alpha);

    // Update world matrices after root transform so finger parent spaces are exact!
    this.modelRoot.updateMatrixWorld(true);

    // 3) Solve each finger chain hierarchically parent -> child
    // Note: if wrist rotation tracking is disabled, rotate target vectors into the model's locked palm frame
    // so fingers still curl accurately even while the hand stays upright!
    let frameInv = null;
    if (!this.trackRotation) {
      frameInv = _qPalmDelta.clone().invert();
    }

    for (const chain of FINGER_CHAINS) {
      for (const seg of chain.bones) {
        const bone = this.bones.get(seg.bone);
        const rest = this.restData.get(seg.bone);
        if (!bone || !rest || !bone.parent) continue;

        _vTarget.copy(pts[seg.lmB]).sub(pts[seg.lmA]);
        if (_vTarget.lengthSq() < 1e-8) continue;
        _vTarget.normalize();
        if (frameInv) _vTarget.applyQuaternion(frameInv);

        // Current parent world quaternion (includes already-solved parent phalanges!)
        bone.parent.getWorldQuaternion(_qParentWorld);

        // What world orientation & direction would this bone have if left at its rest local rotation?
        _qRestIfUnrotated.copy(_qParentWorld).multiply(rest.restLocalQuat);
        _vCurr.copy(rest.restLocalAxis).applyQuaternion(_qRestIfUnrotated).normalize();

        // Shortest-arc swing rotation in world space from _vCurr -> _vTarget
        _qDeltaWorld.setFromUnitVectors(_vCurr, _vTarget);

        // Apply curl gain + anatomical max angle clamp
        const wClamped = THREE.MathUtils.clamp(_qDeltaWorld.w, -1, 1);
        let angle = 2 * Math.acos(wClamped);
        if (angle > 1e-4) {
          const s = Math.sqrt(Math.max(1e-8, 1 - wClamped * wClamped));
          _axis.set(_qDeltaWorld.x / s, _qDeltaWorld.y / s, _qDeltaWorld.z / s).normalize();
          const scaledAngle = THREE.MathUtils.clamp(
            angle * seg.weight * this.curlGain,
            0,
            seg.maxAngle
          );
          _qDeltaWorld.setFromAxisAngle(_axis, scaledAngle);
        } else {
          _qDeltaWorld.copy(_qIdentity);
        }

        // Convert world target orientation into bone's local quaternion
        _qTargetWorld.copy(_qDeltaWorld).multiply(_qRestIfUnrotated);
        _qParentInv.copy(_qParentWorld).invert();
        _qLocalTarget.copy(_qParentInv).multiply(_qTargetWorld);

        bone.quaternion.slerp(_qLocalTarget, alpha);
        bone.updateMatrixWorld(true);
      }
    }
  }

  /**
   * Determine if the 3D landmark configuration has left-hand chirality relative to a right hand
   * by checking whether the thumb sticks out on the same side as a right hand or mirrored.
   * For a right hand in Three.js space (X right, Y up, Z toward camera):
   * - Palm normal = (Index_MCP - Pinky_MCP) x (Middle_MCP - Wrist) points OUT of the palm.
   * - Wait: when fingers curl toward the palm, the curl direction is ALWAYS along +PalmNormal for a right hand
   *   and -PalmNormal for a left hand! Even simpler: MediaPipe's handedness works great when combined with
   *   checking thumb CMC (1) relative to wrist-index-pinky plane.
   */
  _isLeftHandGeometry(worldLandmarks) {
    // MediaPipe's worldLandmarks are in camera space; thumb is on Index side (+X if palm faces camera for Right hand).
    // Checking chirality via palm-curled-normal isn't reliable on flat hands, so we use MediaPipe's
    // handedness string via applyMediaPipeWithHandedness when available. Here we return false as fallback.
    return false;
  }

  /**
   * Overload using MediaPipe's reported handedness classification.
   */
  applyDetection(result) {
    if (!result || !result.worldLandmarks || result.worldLandmarks.length === 0) {
      return null;
    }
    const worldLms = result.worldLandmarks[0];
    const normLms = result.landmarks ? result.landmarks[0] : null;
    const rawCat = result.handedness?.[0]?.[0]?.categoryName || 'Right';
    const score = result.handedness?.[0]?.[0]?.score ?? 1;

    // Override _isLeftHandGeometry using MediaPipe's classifier:
    // Note: MediaPipe classifies handedness assuming a mirrored selfie image by default,
    // so in a normal non-mirrored video, "Right" from MediaPipe often means the subject's Left hand
    // and vice-versa. Let's check geometry directly for thumb side when palm faces camera vs back!
    // Actually, for a non-mirrored camera looking at a RIGHT hand's PALM:
    // - Thumb is on the LEFT side of the image (smaller X), Pinky is on the RIGHT (larger X).
    // Wait: look at someone holding up their RIGHT hand with palm facing you: their thumb is on YOUR LEFT (-X)!
    // Look at our 3D model in front_minusY (palm facing camera): thumb is on +X (viewer's RIGHT)!
    // WAIT A SECOND! Let's verify that carefully!!
    // Hold up your RIGHT hand facing a mirror / looking at your OWN palm: thumb is on YOUR RIGHT (+X)!
    // Hold up your RIGHT hand facing SOMEONE ELSE (a camera across from you):
    //   From the camera's viewpoint looking at your palm, your thumb is on the camera's LEFT (-X)!!
    //   AND your index->pinky goes left-to-right (+X), so (Index - Pinky) points -X!
    //   Then (Index - Pinky) x (Middle - Wrist) = (-X) x (+Y) = -Z (pointing AWAY from the camera, i.e., out the BACK of the hand)!
    // WHOA!! WHAT A CATCH!!
    // Let's verify the cross product right now with math!
    // For a RIGHT HAND in Three.js (right-handed coords):
    //   - Look at your own RIGHT hand palm (thumb on +X, pinky on -X, fingers +Y, palm facing YOU = +Z):
    //     Index - Pinky = (+X). Middle - Wrist = (+Y).
    //     (+X) x (+Y) = +Z (OUT OF PALM)!
    //   - Now rotate that SAME RIGHT HAND 180° around Y so its PALM faces AWAY (-Z) and you see the BACK of your right hand:
    //     Thumb is now on -X, Pinky is on +X, fingers +Y.
    //     Index - Pinky = (-X). Middle - Wrist = (+Y).
    //     (-X) x (+Y) = -Z (STILL OUT OF PALM!! Because a rigid 3D rotation preserves right-handed cross products!!)
    //   - Now test a LEFT HAND in Three.js:
    //     Look at your own LEFT hand palm (thumb on -X, pinky on +X, fingers +Y, palm facing YOU = +Z):
    //     Index - Pinky = (-X). Middle - Wrist = (+Y).
    //     (-X) x (+Y) = -Z (INTO THE PALM — OPPOSITE OF PALM NORMAL!!)
    //
    // OH!! YES!! Rigid 3D rotation ALWAYS preserves handedness (det = +1), while Left vs Right is a reflection (det = -1)!!
    // That means:
    //   - ANY REAL RIGHT HAND (regardless of whether palm faces camera or back faces camera!) works DIRECTLY with xSign = +1!
    //   - ANY REAL LEFT HAND needs xSign = -1 (reflection!) to become a Right Hand for our Right-Hand 3D mesh!
    //   - And what does MediaPipe report for a non-mirrored video?
    //     MediaPipe's docs explicitly state: HandLandmarker assumes mirrored input, so for a non-mirrored video:
    //     a person's REAL RIGHT HAND is labeled "Left", and a REAL LEFT HAND is labeled "Right"!
    //     Wait — in webcam selfie mode (CSS mirrored, raw video unmirrored), MediaPipe's label matches the person's real hand when image is flipped, or is inverted on raw video!
    // Let's expose this cleanly in the UI dropdown ("Auto", "Direct (Right Hand)", "Mirror X (Left Hand)") AND check!

    const prevFn = this._isLeftHandGeometry;
    this._isLeftHandGeometry = () => {
      // On raw non-mirrored video, MediaPipe's 'Right' label corresponds to a subject's Left hand in camera frame.
      // Let's check: if a user holds their right hand in front of a phone camera (back camera, non-mirrored),
      // MediaPipe returns categoryName === 'Left'. If they use front selfie camera (often mirrored by iOS/Android),
      // MediaPipe returns 'Right'. We can detect which one it is by default or mirror on 'Left' in mirrorMode='auto'.
      return rawCat === 'Left';
    };

    this.applyMediaPipe(worldLms, normLms, rawCat);
    this._isLeftHandGeometry = prevFn;

    return {
      handedness: rawCat,
      score,
      mirrored: this.mirrorMode === 'force' || (this.mirrorMode === 'auto' && rawCat === 'Left'),
    };
  }

  /**
   * Apply manual curl angles (in degrees) per finger for rig inspection / testing.
   * @param {{thumb:number, index:number, middle:number, ring:number, pinky:number}} curls
   */
  applyManualCurls(curls) {
    this.modelRoot.position.copy(this.baseRootPosition);
    this.modelRoot.quaternion.copy(this.baseRootQuaternion);
    this.modelRoot.updateMatrixWorld(true);

    // Reset all bones to rest first
    for (const [name, bone] of this.bones) {
      const rest = this.restData.get(name);
      if (rest) bone.quaternion.copy(rest.restLocalQuat);
    }
    this.modelRoot.updateMatrixWorld(true);

    const applyWorldAxisCurl = (boneName, axisWorld, deg) => {
      const bone = this.bones.get(boneName);
      const rest = this.restData.get(boneName);
      if (!bone || !rest || !bone.parent) return;

      bone.parent.getWorldQuaternion(_qParentWorld);
      _qRestIfUnrotated.copy(_qParentWorld).multiply(rest.restLocalQuat);

      _qDeltaWorld.setFromAxisAngle(axisWorld, THREE.MathUtils.degToRad(deg));
      _qTargetWorld.copy(_qDeltaWorld).multiply(_qRestIfUnrotated);
      _qParentInv.copy(_qParentWorld).invert();
      bone.quaternion.copy(_qParentInv).multiply(_qTargetWorld);
      bone.updateMatrixWorld(true);
    };

    // For our Right Hand in glTF Y-up (palm faces +Z, fingers +Y, thumb +X):
    // Curling fingers toward palm (+Z) is a positive rotation around +X!
    const xAxis = new THREE.Vector3(1, 0, 0);
    const thumbAxis = new THREE.Vector3(0.35, -0.85, 0.35).normalize();

    const t = curls.thumb || 0;
    applyWorldAxisCurl('Thumb_CMC', thumbAxis, t * 0.45);
    applyWorldAxisCurl('Thumb_MCP', thumbAxis, t * 0.65);
    applyWorldAxisCurl('Thumb_IP', thumbAxis, t * 0.75);
    applyWorldAxisCurl('Thumb_Tip', thumbAxis, t * 0.4);

    const fingerMap = [
      ['index', ['Index_MCP', 'Index_PIP', 'Index_DIP'], [0.65, 0.9, 0.65]],
      ['middle', ['Middle_MCP', 'Middle_PIP', 'Middle_DIP'], [0.65, 0.9, 0.65]],
      ['ring', ['Ring_MCP', 'Ring_PIP', 'Ring_DIP'], [0.65, 0.9, 0.65]],
      ['pinky', ['Pinky_MCP', 'Pinky_PIP'], [0.75, 1.05]],
    ];

    for (const [key, boneNames, weights] of fingerMap) {
      const deg = curls[key] || 0;
      boneNames.forEach((bname, i) => {
        applyWorldAxisCurl(bname, xAxis, deg * weights[i]);
      });
    }
  }

  /**
   * Procedural "Mystical Spell" showcase animation so users can immediately see
   * the rigged hand animating cleanly before uploading a video.
   */
  applyDemoAnimation(elapsedSec) {
    const t = elapsedSec;
    // Gentle mystical hover & wrist sway
    this.modelRoot.position.set(
      this.baseRootPosition.x + Math.sin(t * 1.1) * 0.04,
      this.baseRootPosition.y + Math.sin(t * 1.8) * 0.035,
      this.baseRootPosition.z
    );
    const swayEuler = new THREE.Euler(
      Math.sin(t * 0.9) * 0.14,
      Math.sin(t * 0.65) * 0.28,
      Math.cos(t * 0.8) * 0.1,
      'YXZ'
    );
    this.modelRoot.quaternion.setFromEuler(swayEuler).multiply(this.baseRootQuaternion);
    this.modelRoot.updateMatrixWorld(true);

    // Wave of mystical finger articulation
    const wave = (phase) => 12 + (Math.sin(t * 2.4 - phase) * 0.5 + 0.5) * 68;
    const curls = {
      thumb: 10 + (Math.sin(t * 1.9 + 0.4) * 0.5 + 0.5) * 44,
      index: wave(0.0),
      middle: wave(0.55),
      ring: wave(1.1),
      pinky: wave(1.65),
    };

    // Apply curls on top of the swayed root
    for (const [name, bone] of this.bones) {
      const rest = this.restData.get(name);
      if (rest) bone.quaternion.copy(rest.restLocalQuat);
    }
    this.modelRoot.updateMatrixWorld(true);

    const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(this.modelRoot.quaternion).normalize();
    const thumbAxis = new THREE.Vector3(0.35, -0.85, 0.35)
      .normalize()
      .applyQuaternion(this.modelRoot.quaternion)
      .normalize();

    const applyCurl = (boneName, axisWorld, deg) => {
      const bone = this.bones.get(boneName);
      const rest = this.restData.get(boneName);
      if (!bone || !rest || !bone.parent) return;
      bone.parent.getWorldQuaternion(_qParentWorld);
      _qRestIfUnrotated.copy(_qParentWorld).multiply(rest.restLocalQuat);
      _qDeltaWorld.setFromAxisAngle(axisWorld, THREE.MathUtils.degToRad(deg));
      _qTargetWorld.copy(_qDeltaWorld).multiply(_qRestIfUnrotated);
      _qParentInv.copy(_qParentWorld).invert();
      bone.quaternion.copy(_qParentInv).multiply(_qTargetWorld);
      bone.updateMatrixWorld(true);
    };

    applyCurl('Thumb_CMC', thumbAxis, curls.thumb * 0.45);
    applyCurl('Thumb_MCP', thumbAxis, curls.thumb * 0.65);
    applyCurl('Thumb_IP', thumbAxis, curls.thumb * 0.75);
    applyCurl('Thumb_Tip', thumbAxis, curls.thumb * 0.35);

    const fingers = [
      ['Index', curls.index, ['Index_MCP', 'Index_PIP', 'Index_DIP'], [0.65, 0.9, 0.6]],
      ['Middle', curls.middle, ['Middle_MCP', 'Middle_PIP', 'Middle_DIP'], [0.65, 0.9, 0.6]],
      ['Ring', curls.ring, ['Ring_MCP', 'Ring_PIP', 'Ring_DIP'], [0.65, 0.9, 0.6]],
      ['Pinky', curls.pinky, ['Pinky_MCP', 'Pinky_PIP'], [0.75, 1.0]],
    ];
    for (const [, deg, bnames, weights] of fingers) {
      bnames.forEach((b, i) => applyCurl(b, xAxis, deg * weights[i]));
    }
  }

  /**
   * Snapshot current root + bone local quaternions for animation export.
   */
  captureKeyframe(timeSec) {
    const bones = {};
    for (const [name, bone] of this.bones) {
      bones[name] = [
        +bone.quaternion.x.toFixed(5),
        +bone.quaternion.y.toFixed(5),
        +bone.quaternion.z.toFixed(5),
        +bone.quaternion.w.toFixed(5),
      ];
    }
    return {
      t: +timeSec.toFixed(4),
      rootPos: [
        +this.modelRoot.position.x.toFixed(5),
        +this.modelRoot.position.y.toFixed(5),
        +this.modelRoot.position.z.toFixed(5),
      ],
      rootQuat: [
        +this.modelRoot.quaternion.x.toFixed(5),
        +this.modelRoot.quaternion.y.toFixed(5),
        +this.modelRoot.quaternion.z.toFixed(5),
        +this.modelRoot.quaternion.w.toFixed(5),
      ],
      bones,
    };
  }
}
