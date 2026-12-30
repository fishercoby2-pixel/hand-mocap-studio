import * as THREE from 'three';

// MediaPipe hand skeleton connections for 2D/3D debug visualization
export const MP_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

// Natural resting finger splay offsets (radians, +X = toward thumb)
const REST_FINGER_SPLAY = {
  index: 0.14,
  middle: 0.0,
  ring: -0.11,
  pinky: -0.24,
};

// Reusable scratch objects (zero per-frame GC churn)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vProx = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vDist = new THREE.Vector3();
const _vCurr = new THREE.Vector3();
const _vTarget = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _flexAxis = new THREE.Vector3();
const _splayAxis = new THREE.Vector3();
const _thumbAxis = new THREE.Vector3();
const _qParentWorld = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _qRestIfUnrotated = new THREE.Quaternion();
const _qDeltaWorld = new THREE.Quaternion();
const _qFlex = new THREE.Quaternion();
const _qSplay = new THREE.Quaternion();
const _qTargetWorld = new THREE.Quaternion();
const _qLocalTarget = new THREE.Quaternion();
const _qPalmDelta = new THREE.Quaternion();
const _qPerspOffset = new THREE.Quaternion();
const _mObs = new THREE.Matrix4();
const _mObsInv = new THREE.Matrix4();
const _mDelta = new THREE.Matrix4();

/**
 * Signed hinge angle from 2D vector (ay, az) -> (by, bz) where +Y is straight up and +Z is palm-curl.
 * Positive = curling forward toward palm (+Z).
 */
function signedCurlAngleYZ(a, b) {
  const aLen = Math.hypot(a.y, a.z);
  const bLen = Math.hypot(b.y, b.z);
  if (aLen < 1e-5 || bLen < 1e-5) return 0;
  const ay = a.y / aLen;
  const az = a.z / aLen;
  const by = b.y / bLen;
  const bz = b.z / bLen;
  const dot = THREE.MathUtils.clamp(ay * by + az * bz, -1, 1);
  // Cross product in YZ plane: ay*bz - az*by > 0 means rotating from +Y toward +Z (palm curl!)
  const cross = ay * bz - az * by;
  return Math.atan2(cross, dot);
}

/**
 * Unsigned 3D angle between two vectors, gently blended with YZ signed curl so even
 * slightly angled fingers give clean pure flexion angles without sideways wobble.
 */
function hingeFlexAngle(parentSeg, childSeg, minRad, maxRad) {
  const yzAng = signedCurlAngleYZ(parentSeg, childSeg);
  // Also compute pure 3D bend magnitude so curl stays strong even when viewed obliquely
  const pLen = parentSeg.length();
  const cLen = childSeg.length();
  if (pLen < 1e-5 || cLen < 1e-5) return 0;
  const dot3 = THREE.MathUtils.clamp(parentSeg.dot(childSeg) / (pLen * cLen), -1, 1);
  const ang3 = Math.acos(dot3);
  const signed = yzAng >= -0.08 ? Math.max(yzAng, ang3 * 0.92) : yzAng;
  return THREE.MathUtils.clamp(signed, minRad, maxRad);
}

export class HandRetargeter {
  constructor(modelRoot, skeleton, modelKind = 'clean') {
    this.modelRoot = modelRoot;
    this.skeleton = skeleton;
    this.modelKind = modelKind; // 'clean' | 'mystical'
    this.bones = new Map();
    this.restData = new Map();

    // User-tunable options
    this.smoothing = 0.45;
    this.curlGain = 1.05;
    this.mirrorMode = 'auto'; // 'auto' | 'none' | 'force'
    this.videoPerspective = 'front'; // 'front' | 'side' | 'overhead' | 'pov'
    this.trackPosition = true;
    this.trackRotation = true;

    this.baseRootPosition = modelRoot.position.clone();
    this.baseRootQuaternion = modelRoot.quaternion.clone();
    this.targetRootPos = this.baseRootPosition.clone();
    this.targetRootQuat = this.baseRootQuaternion.clone();
    this.hasPrevPalm = false;
    this.prevPalmQuat = new THREE.Quaternion();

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

    for (const [name, bone] of this.bones) {
      const restLocalQuat = bone.quaternion.clone();
      const restWorldQuat = new THREE.Quaternion();
      bone.getWorldQuaternion(restWorldQuat);

      let restWorldDir;
      const boneChild = bone.children.find((c) => c.isBone);
      if (boneChild) {
        const head = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld);
        const tail = new THREE.Vector3().setFromMatrixPosition(boneChild.matrixWorld);
        restWorldDir = tail.sub(head);
        if (restWorldDir.lengthSq() < 1e-8) restWorldDir.set(0, 1, 0);
        else restWorldDir.normalize();
      } else {
        restWorldDir = new THREE.Vector3(0, 1, 0);
      }

      const restLocalAxis = restWorldDir
        .clone()
        .applyQuaternion(restWorldQuat.clone().invert())
        .normalize();

      this.restData.set(name, {
        restLocalQuat,
        restWorldQuat,
        restWorldDir,
        restLocalAxis,
      });
    }

    // Orthonormal Rest Palm Basis from model knuckles
    // Right hand in glTF Y-up: +X thumb (radial), +Y fingers (distal), +Z out of palm (palmar)
    const pPalm = worldPos('Palm');
    const pIndex = worldPos('Index_MCP');
    const pMiddle = worldPos('Middle_MCP');
    const pPinky = worldPos('Pinky_MCP');

    const rUp = pMiddle.clone().sub(pPalm).normalize();
    const rAcross = pIndex.clone().sub(pPinky).normalize();
    const rNormal = new THREE.Vector3().crossVectors(rAcross, rUp).normalize();
    const rSide = new THREE.Vector3().crossVectors(rUp, rNormal).normalize();

    this.restPalmBasis = new THREE.Matrix4().makeBasis(rSide, rUp, rNormal);
    this.restPalmBasisInv = this.restPalmBasis.clone().transpose();
    this.restPalmSide = rSide.clone();
    this.restPalmUp = rUp.clone();
    this.restPalmNormal = rNormal.clone();

    // Capture rest thumb CMC direction in rest palm basis for clean opposition delta
    const thumbCmc = this.restData.get('Thumb_CMC');
    this.restThumbDirInPalm = thumbCmc
      ? thumbCmc.restWorldDir.clone().applyMatrix4(this.restPalmBasisInv).normalize()
      : new THREE.Vector3(0.55, 0.72, 0.25).normalize();
  }

  _createLandmarkDebugGroup() {
    this.landmarkGroup = new THREE.Group();
    this.landmarkGroup.name = 'MediaPipe3DLandmarks';
    this.landmarkGroup.visible = false;

    const sphereGeo = new THREE.SphereGeometry(0.013, 12, 12);
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0xff9c47,
      emissive: 0xff6a1a,
      emissiveIntensity: 0.75,
    });
    const jointMat = new THREE.MeshStandardMaterial({
      color: 0xf4d892,
      emissive: 0x997228,
      emissiveIntensity: 0.55,
    });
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
    const lineMat = new THREE.LineBasicMaterial({ color: 0xe6be6a, transparent: true, opacity: 0.85 });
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
    this.hasPrevPalm = false;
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
   * Apply a clean world-axis rotation delta on top of a bone's rest pose,
   * with smooth SLERP interpolation (eliminates twist drift & morphing).
   */
  _applyBoneWorldDelta(boneName, qDeltaWorld, alpha) {
    const bone = this.bones.get(boneName);
    const rest = this.restData.get(boneName);
    if (!bone || !rest || !bone.parent) return;

    bone.parent.getWorldQuaternion(_qParentWorld);
    _qRestIfUnrotated.copy(_qParentWorld).multiply(rest.restLocalQuat);
    _qTargetWorld.copy(qDeltaWorld).multiply(_qRestIfUnrotated);
    _qParentInv.copy(_qParentWorld).invert();
    _qLocalTarget.copy(_qParentInv).multiply(_qTargetWorld);

    if (alpha >= 0.999) {
      bone.quaternion.copy(_qLocalTarget);
    } else {
      bone.quaternion.slerp(_qLocalTarget, alpha);
    }
    bone.updateMatrixWorld(true);
  }

  _getPerspectiveOffsetQuat() {
    _qPerspOffset.identity();
    if (this.videoPerspective === 'side') {
      // Video filmed from side profile: rotate hand 75° around Y so it faces viewer nicely
      _qPerspOffset.setFromAxisAngle(_axis.set(0, 1, 0), THREE.MathUtils.degToRad(-65));
    } else if (this.videoPerspective === 'overhead') {
      // Video filmed top-down over a desk: tilt hand upright by 70° around X
      _qPerspOffset.setFromAxisAngle(_axis.set(1, 0, 0), THREE.MathUtils.degToRad(-70));
    } else if (this.videoPerspective === 'pov') {
      // First-person POV looking at back of own hand
      _qPerspOffset.setFromAxisAngle(_axis.set(1, 0, 0), THREE.MathUtils.degToRad(-45));
    }
    return _qPerspOffset;
  }

  /**
   * Apply a MediaPipe HandLandmarker result using anatomical hinge-constrained retargeting.
   */
  applyDetection(result) {
    if (!result || !result.worldLandmarks || result.worldLandmarks.length === 0) {
      return null;
    }
    const worldLms = result.worldLandmarks[0];
    const normLms = result.landmarks ? result.landmarks[0] : null;
    const rawCat = result.handedness?.[0]?.[0]?.categoryName || 'Right';
    const score = result.handedness?.[0]?.[0]?.score ?? 1;

    let mirrorX = false;
    if (this.mirrorMode === 'force') {
      mirrorX = true;
    } else if (this.mirrorMode === 'auto') {
      mirrorX = rawCat === 'Left';
    }

    this._applyLandmarks(worldLms, normLms, mirrorX);

    return {
      handedness: rawCat,
      score,
      mirrored: mirrorX,
    };
  }

  _applyLandmarks(worldLandmarks, normLandmarks, mirrorX) {
    if (!worldLandmarks || worldLandmarks.length < 21) return;

    const xSign = mirrorX ? -1 : 1;
    const pts = worldLandmarks.map((lm) => new THREE.Vector3(lm.x * xSign, -lm.y, -lm.z));

    // Update 3D landmark debug visualizer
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

    const alpha = 1.0 - THREE.MathUtils.clamp(this.smoothing, 0.04, 0.92);

    // 1) Robust Palm Orthonormal Basis using wrist (0), index MCP (5), middle MCP (9), pinky MCP (17)
    // Using the triangle (0 -> 5) and (0 -> 17) is far more stable from side perspectives than (5 - 17) alone.
    const vWristToMid = _vA.copy(pts[9]).sub(pts[0]);
    const vWristToIdx = _vB.copy(pts[5]).sub(pts[0]);
    const vWristToPnk = _vC.copy(pts[17]).sub(pts[0]);

    const oUp = vWristToMid.clone().normalize();
    // Normal out of palm = (wrist->index) x (wrist->pinky) for a right hand?
    // Check: index is (+X, +Y), pinky is (-X, +Y) -> (+X,+Y,0) x (-X,+Y,0) = (0, 0, +2XY) = +Z (OUT OF PALM)!
    // Wait: let's double check! (1, 1, 0) x (-1, 1, 0) = (0, 0, 1*1 - 1*(-1)) = (0, 0, +2) = +Z!! EXACT!!
    const oNormal = _vD.crossVectors(vWristToIdx, vWristToPnk);
    if (oNormal.lengthSq() < 1e-8) return;
    oNormal.normalize();
    const oSide = new THREE.Vector3().crossVectors(oUp, oNormal).normalize();
    // Re-orthogonalize oNormal so basis is strictly orthonormal
    oNormal.crossVectors(oSide, oUp).normalize();

    _mObs.makeBasis(oSide, oUp, oNormal);
    _mObsInv.copy(_mObs).transpose();

    // Compute world palm delta quaternion
    _mDelta.multiplyMatrices(_mObs, this.restPalmBasisInv);
    _qPalmDelta.setFromRotationMatrix(_mDelta);

    // Apply optional input-video perspective offset
    const qOffset = this._getPerspectiveOffsetQuat();
    _qPalmDelta.premultiply(qOffset);

    // Guard against sudden 180° depth-flip glitches when hand is filmed edge-on from the side
    if (this.hasPrevPalm) {
      if (this.prevPalmQuat.dot(_qPalmDelta) < 0) {
        _qPalmDelta.set(-_qPalmDelta.x, -_qPalmDelta.y, -_qPalmDelta.z, -_qPalmDelta.w);
      }
      const angDiff = this.prevPalmQuat.angleTo(_qPalmDelta);
      // If a single frame jumps > 75° (classic depth-ambiguity flip), heavily damp that spike
      const rotAlpha = angDiff > 1.3 ? alpha * 0.22 : alpha;
      if (this.trackRotation) {
        this.targetRootQuat.copy(_qPalmDelta).multiply(this.baseRootQuaternion);
      } else {
        this.targetRootQuat.copy(this.baseRootQuaternion);
      }
      this.modelRoot.quaternion.slerp(this.targetRootQuat, rotAlpha);
    } else {
      this.hasPrevPalm = true;
      if (this.trackRotation) {
        this.targetRootQuat.copy(_qPalmDelta).multiply(this.baseRootQuaternion);
      } else {
        this.targetRootQuat.copy(this.baseRootQuaternion);
      }
      this.modelRoot.quaternion.copy(this.targetRootQuat);
    }
    this.prevPalmQuat.copy(_qPalmDelta);

    // 2) Optional smooth wrist translation
    if (this.trackPosition && normLandmarks && normLandmarks.length >= 10) {
      const wrist2d = normLandmarks[0];
      const mid2d = normLandmarks[9];
      const apparentSize = Math.hypot(mid2d.x - wrist2d.x, mid2d.y - wrist2d.y);
      const tx = (wrist2d.x - 0.5) * (mirrorX ? -1.25 : 1.25);
      const ty = (0.65 - wrist2d.y) * 1.1;
      const tz = THREE.MathUtils.clamp((apparentSize - 0.26) * 1.8, -0.45, 0.45);
      this.targetRootPos.set(
        this.baseRootPosition.x + tx,
        this.baseRootPosition.y + ty,
        this.baseRootPosition.z + tz
      );
    } else {
      this.targetRootPos.copy(this.baseRootPosition);
    }
    this.modelRoot.position.lerp(this.targetRootPos, alpha);
    this.modelRoot.updateMatrixWorld(true);

    // 3) Transform all 21 landmarks into Observed Palm Local Frame:
    //    +X = radial (thumb), +Y = distal (fingers up), +Z = palmar (curl direction)
    const wristPt = pts[0];
    const localPts = pts.map((p) => p.clone().sub(wristPt).applyMatrix4(_mObsInv));

    // Current world-space flexion & splay axes derived from the live modelRoot orientation
    const rootQ = this.modelRoot.quaternion;
    _flexAxis.copy(this.restPalmSide).applyQuaternion(rootQ).normalize();
    _splayAxis.copy(this.restPalmNormal).applyQuaternion(rootQ).normalize();

    const gain = this.curlGain;

    // 4) Solve the 4 fingers with strict anatomical 2-DOF MCP + 1-DOF Hinge PIP & DIP!
    //    Zero sideways bending on PIP/DIP, zero axial twist -> ZERO MORPHING!
    const fingerSpecs = [
      { key: 'index', prefix: 'Index', lms: [5, 6, 7, 8] },
      { key: 'middle', prefix: 'Middle', lms: [9, 10, 11, 12] },
      { key: 'ring', prefix: 'Ring', lms: [13, 14, 15, 16] },
      { key: 'pinky', prefix: 'Pinky', lms: [17, 18, 19, 20] },
    ];

    for (const f of fingerSpecs) {
      const [iMcp, iPip, iDip, iTip] = f.lms;
      _vProx.copy(localPts[iPip]).sub(localPts[iMcp]);
      _vMid.copy(localPts[iDip]).sub(localPts[iPip]);
      _vDist.copy(localPts[iTip]).sub(localPts[iDip]);

      // MCP: Flexion (curl toward +Z) + clamped Splay (spread along X)
      const rawMcpFlex = Math.atan2(_vProx.z, Math.max(1e-4, _vProx.y)) * gain;
      const mcpFlex = THREE.MathUtils.clamp(rawMcpFlex, -0.26, 1.58);

      const rawSplay = Math.atan2(_vProx.x, Math.hypot(_vProx.y, _vProx.z)) - REST_FINGER_SPLAY[f.key];
      // Reduce splay smoothly as fingers curl into a fist (anatomically fingers converge when clenched!)
      const curlAtten = 1.0 - THREE.MathUtils.clamp(mcpFlex / 1.5, 0, 0.85);
      const mcpSplay = THREE.MathUtils.clamp(rawSplay * 0.7 * curlAtten, -0.34, 0.34);

      _qFlex.setFromAxisAngle(_flexAxis, mcpFlex);
      _qSplay.setFromAxisAngle(_splayAxis, -mcpSplay);
      _qDeltaWorld.copy(_qFlex).multiply(_qSplay);
      this._applyBoneWorldDelta(`${f.prefix}_MCP`, _qDeltaWorld, alpha);

      // PIP: Pure 1-DOF hinge!
      const pipFlex = THREE.MathUtils.clamp(
        hingeFlexAngle(_vProx, _vMid, -0.05, 1.85) * gain,
        -0.05,
        1.88
      );
      // DIP: Pure 1-DOF hinge!
      const dipFlex = THREE.MathUtils.clamp(
        hingeFlexAngle(_vMid, _vDist, -0.05, 1.48) * gain,
        -0.05,
        1.52
      );

      if (this.bones.has(`${f.prefix}_DIP`)) {
        _qDeltaWorld.setFromAxisAngle(_flexAxis, pipFlex);
        this._applyBoneWorldDelta(`${f.prefix}_PIP`, _qDeltaWorld, alpha);

        _qDeltaWorld.setFromAxisAngle(_flexAxis, dipFlex);
        this._applyBoneWorldDelta(`${f.prefix}_DIP`, _qDeltaWorld, alpha);
      } else {
        // 2-phalanx fallback (e.g. Mystical Hand's Pinky)
        const combined = THREE.MathUtils.clamp(pipFlex + dipFlex * 0.55, -0.05, 1.95);
        _qDeltaWorld.setFromAxisAngle(_flexAxis, combined);
        this._applyBoneWorldDelta(`${f.prefix}_PIP`, _qDeltaWorld, alpha);
      }
    }

    // 5) Solve Thumb (CMC opposition swing + anatomical MCP & IP hinge curl)
    const vThMeta = localPts[2].clone().sub(localPts[1]);
    const vThProx = localPts[3].clone().sub(localPts[2]);
    const vThDist = localPts[4].clone().sub(localPts[3]);

    // Thumb CMC: damped shortest-arc opposition relative to rest thumb metacarpal in palm space
    if (vThMeta.lengthSq() > 1e-6) {
      vThMeta.normalize();
      _qDeltaWorld.setFromUnitVectors(this.restThumbDirInPalm, vThMeta);
      const wC = THREE.MathUtils.clamp(_qDeltaWorld.w, -1, 1);
      const ang = 2 * Math.acos(wC);
      if (ang > 1e-4) {
        const s = Math.sqrt(Math.max(1e-8, 1 - wC * wC));
        _axis.set(_qDeltaWorld.x / s, _qDeltaWorld.y / s, _qDeltaWorld.z / s).normalize();
        // Transform palm-local rotation axis into world space
        _axis.applyMatrix4(this.restPalmBasis).applyQuaternion(rootQ).normalize();
        const clamped = THREE.MathUtils.clamp(ang * 0.72 * gain, 0, 0.92);
        _qDeltaWorld.setFromAxisAngle(_axis, clamped);
      } else {
        _qDeltaWorld.identity();
      }
      this._applyBoneWorldDelta('Thumb_CMC', _qDeltaWorld, alpha);
    }

    // Thumb flexion axis (folds thumb cleanly across the palm toward pinky/index pads)
    _thumbAxis.set(0.32, -0.84, 0.44).normalize().applyQuaternion(rootQ).normalize();

    const thMcpFlex = THREE.MathUtils.clamp(
      this._thumbBendAngle(vThMeta, vThProx) * gain,
      -0.18,
      1.15
    );
    const thIpFlex = THREE.MathUtils.clamp(
      this._thumbBendAngle(vThProx, vThDist) * gain,
      -0.2,
      1.42
    );

    _qDeltaWorld.setFromAxisAngle(_thumbAxis, thMcpFlex);
    this._applyBoneWorldDelta('Thumb_MCP', _qDeltaWorld, alpha);

    _qDeltaWorld.setFromAxisAngle(_thumbAxis, thIpFlex);
    this._applyBoneWorldDelta('Thumb_IP', _qDeltaWorld, alpha);

    if (this.bones.has('Thumb_Tip')) {
      _qDeltaWorld.setFromAxisAngle(_thumbAxis, thIpFlex * 0.35);
      this._applyBoneWorldDelta('Thumb_Tip', _qDeltaWorld, alpha);
    }
  }

  _thumbBendAngle(segA, segB) {
    const la = segA.length();
    const lb = segB.length();
    if (la < 1e-5 || lb < 1e-5) return 0;
    const dot = THREE.MathUtils.clamp(segA.dot(segB) / (la * lb), -1, 1);
    const ang = Math.acos(dot);
    // Thumb bends inward (toward -X / +Z across palm); check if distal bends inward vs hyperextending outward
    const inward = segB.x / lb < segA.x / la + 0.15;
    return inward ? ang : -ang * 0.35;
  }

  /**
   * Apply manual curl angles (in degrees) per finger for rig inspection / testing.
   */
  applyManualCurls(curls) {
    this.modelRoot.position.copy(this.baseRootPosition);
    this.modelRoot.quaternion.copy(this.baseRootQuaternion);
    this.modelRoot.updateMatrixWorld(true);

    for (const [name, bone] of this.bones) {
      const rest = this.restData.get(name);
      if (rest) bone.quaternion.copy(rest.restLocalQuat);
    }
    this.modelRoot.updateMatrixWorld(true);

    const rootQ = this.modelRoot.quaternion;
    _flexAxis.copy(this.restPalmSide).applyQuaternion(rootQ).normalize();
    _thumbAxis.set(0.32, -0.84, 0.44).normalize().applyQuaternion(rootQ).normalize();

    const applyAngle = (bname, ax, deg) => {
      if (!this.bones.has(bname)) return;
      _qDeltaWorld.setFromAxisAngle(ax, THREE.MathUtils.degToRad(deg));
      this._applyBoneWorldDelta(bname, _qDeltaWorld, 1.0);
    };

    const t = curls.thumb || 0;
    applyAngle('Thumb_CMC', _thumbAxis, t * 0.42);
    applyAngle('Thumb_MCP', _thumbAxis, t * 0.65);
    applyAngle('Thumb_IP', _thumbAxis, t * 0.78);
    applyAngle('Thumb_Tip', _thumbAxis, t * 0.3);

    const fingers = [
      ['index', 'Index'],
      ['middle', 'Middle'],
      ['ring', 'Ring'],
      ['pinky', 'Pinky'],
    ];
    for (const [key, prefix] of fingers) {
      const deg = curls[key] || 0;
      applyAngle(`${prefix}_MCP`, _flexAxis, deg * 0.72);
      if (this.bones.has(`${prefix}_DIP`)) {
        applyAngle(`${prefix}_PIP`, _flexAxis, deg * 0.92);
        applyAngle(`${prefix}_DIP`, _flexAxis, deg * 0.64);
      } else {
        applyAngle(`${prefix}_PIP`, _flexAxis, deg * 1.05);
      }
    }
  }

  /**
   * Procedural "Spell Demo" showcase animation.
   */
  applyDemoAnimation(elapsedSec) {
    const t = elapsedSec;
    this.modelRoot.position.set(
      this.baseRootPosition.x + Math.sin(t * 1.1) * 0.035,
      this.baseRootPosition.y + Math.sin(t * 1.8) * 0.03,
      this.baseRootPosition.z
    );
    const swayEuler = new THREE.Euler(
      Math.sin(t * 0.9) * 0.14,
      Math.sin(t * 0.65) * 0.32,
      Math.cos(t * 0.8) * 0.09,
      'YXZ'
    );
    this.modelRoot.quaternion.setFromEuler(swayEuler).multiply(this.baseRootQuaternion);
    this.modelRoot.updateMatrixWorld(true);

    const wave = (phase) => 12 + (Math.sin(t * 2.4 - phase) * 0.5 + 0.5) * 72;
    const curls = {
      thumb: 10 + (Math.sin(t * 1.9 + 0.4) * 0.5 + 0.5) * 44,
      index: wave(0.0),
      middle: wave(0.55),
      ring: wave(1.1),
      pinky: wave(1.65),
    };

    for (const [name, bone] of this.bones) {
      const rest = this.restData.get(name);
      if (rest) bone.quaternion.copy(rest.restLocalQuat);
    }
    this.modelRoot.updateMatrixWorld(true);

    const rootQ = this.modelRoot.quaternion;
    _flexAxis.copy(this.restPalmSide).applyQuaternion(rootQ).normalize();
    _thumbAxis.set(0.32, -0.84, 0.44).normalize().applyQuaternion(rootQ).normalize();

    const applyAngle = (bname, ax, deg) => {
      if (!this.bones.has(bname)) return;
      _qDeltaWorld.setFromAxisAngle(ax, THREE.MathUtils.degToRad(deg));
      this._applyBoneWorldDelta(bname, _qDeltaWorld, 1.0);
    };

    applyAngle('Thumb_CMC', _thumbAxis, curls.thumb * 0.42);
    applyAngle('Thumb_MCP', _thumbAxis, curls.thumb * 0.65);
    applyAngle('Thumb_IP', _thumbAxis, curls.thumb * 0.78);
    applyAngle('Thumb_Tip', _thumbAxis, curls.thumb * 0.3);

    for (const [key, prefix] of [
      ['index', 'Index'],
      ['middle', 'Middle'],
      ['ring', 'Ring'],
      ['pinky', 'Pinky'],
    ]) {
      const deg = curls[key];
      applyAngle(`${prefix}_MCP`, _flexAxis, deg * 0.72);
      if (this.bones.has(`${prefix}_DIP`)) {
        applyAngle(`${prefix}_PIP`, _flexAxis, deg * 0.92);
        applyAngle(`${prefix}_DIP`, _flexAxis, deg * 0.64);
      } else {
        applyAngle(`${prefix}_PIP`, _flexAxis, deg * 1.05);
      }
    }
  }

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
      model: this.modelKind,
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
